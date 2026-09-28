#!/usr/bin/env node
import { fork } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sidecarPath = path.join(root, 'out', 'main', 'piSidecar.js')
const sourceAgentDir = path.join(os.homedir(), '.pi', 'agent')
const probeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-sidecar-probe-'))
const agentDir = path.join(probeRoot, 'pi-agent')
const workspace = path.join(probeRoot, 'workspace')

function copyModelInputs() {
  fs.mkdirSync(agentDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(workspace, { recursive: true, mode: 0o700 })
  for (const name of ['auth.json', 'models.json', 'models-store.json']) {
    const source = path.join(sourceAgentDir, name)
    if (!fs.existsSync(source)) continue
    const target = path.join(agentDir, name)
    fs.copyFileSync(source, target)
    fs.chmodSync(target, 0o600)
  }
}

function classifyFailure(stderr) {
  if (stderr.includes("Named export 'app' not found")) return 'electron_runtime_import'
  if (stderr.includes('No model')) return 'no_available_model'
  return 'sidecar_runtime_error'
}

function runProbe() {
  return new Promise((resolve) => {
    const startedAt = performance.now()
    const stages = []
    let stderr = ''
    let settled = false
    let result
    let forceStop

    const child = fork(sidecarPath, [], {
      cwd: workspace,
      env: { ...process.env, OPENPI_AGENT_DIR: agentDir },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })

    const finish = (ok, detail) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      result = { ok, stages, elapsedMs: Math.round(performance.now() - startedAt), detail }
      if (child.connected) child.send({ type: 'stop' })
      forceStop = setTimeout(() => child.kill(), 1_000)
      forceStop.unref()
    }

    const timeout = setTimeout(() => finish(false, 'probe_timeout'), 60_000)
    child.stderr?.on('data', (chunk) => {
      stderr = `${stderr}${chunk.toString('utf8')}`.slice(-2_000)
    })
    child.on('error', () => finish(false, 'sidecar_spawn_error'))
    child.on('close', (code) => {
      if (forceStop) clearTimeout(forceStop)
      if (!settled) {
        settled = true
        clearTimeout(timeout)
        result = {
          ok: false,
          stages,
          elapsedMs: Math.round(performance.now() - startedAt),
          detail: code === 0 ? 'sidecar_stopped_early' : classifyFailure(stderr),
        }
      }
      resolve(result)
    })
    child.on('message', (message) => {
      if (!message || typeof message !== 'object') return
      if (message.type === 'ready') {
        stages.push({ type: 'ready', atMs: Math.round(performance.now() - startedAt) })
        child.send({ type: 'get_models', requestId: 'probe-models' })
        return
      }
      if (message.type === 'models_result' && message.requestId === 'probe-models') {
        const models = Array.isArray(message.models) ? message.models : []
        stages.push({
          type: 'models_result',
          atMs: Math.round(performance.now() - startedAt),
          count: models.length,
        })
        const model = models.find(
          (candidate) =>
            candidate && typeof candidate.provider === 'string' && typeof candidate.id === 'string'
        )
        if (!model) {
          finish(false, 'no_available_model')
          return
        }
        child.send({
          type: 'start_session',
          requestId: 'probe-session',
          cwd: workspace,
          workspaceTrusted: false,
          preferredModel: { provider: model.provider, modelId: model.id },
        })
        return
      }
      if (message.type === 'session_ready' && message.requestId === 'probe-session') {
        const hasModel = Boolean(message.payload?.model)
        stages.push({
          type: 'session_ready',
          atMs: Math.round(performance.now() - startedAt),
          hasModel,
        })
        finish(hasModel, hasModel ? 'ok' : 'session_ready_without_model')
        return
      }
      if (
        (message.type === 'session_error' || message.type === 'error') &&
        message.requestId === 'probe-session'
      ) {
        finish(false, classifyFailure(stderr))
      }
    })
  })
}

if (!fs.existsSync(sidecarPath)) {
  console.error('Build the sidecar first with npm run build.')
  process.exitCode = 1
} else {
  try {
    copyModelInputs()
    const result = await runProbe()
    console.log(JSON.stringify(result))
    if (!result.ok) process.exitCode = 1
  } finally {
    fs.rmSync(probeRoot, { recursive: true, force: true })
  }
}
