/**
 * piSidecar.ts — Pi SDK agent runtime running in a sidecar child process.
 *
 * Isolates all Pi SDK memory from the main process. Main stays ≤100 MB;
 * Pi SDK (sessions, models, resource loading) lives here and can grow freely.
 *
 * Communication: typed JSON messages over process.parentPort.
 * All heavy imports (Pi SDK, resource loader) happen inside this file only.
 */

import fs from 'node:fs'
import path from 'node:path'
// pi-coding-agent does not re-export these auth types; they come straight from
// pi-ai, which ModelRuntime.login() is defined against (see model-runtime.d.ts).
import type {
  AuthEvent,
  AuthInteraction,
  AuthPrompt,
  AuthType,
  ImageContent,
} from '@earendil-works/pi-ai'
import type {
  AgentSessionEvent,
  AgentSessionRuntime,
  AgentSessionServices,
  CreateAgentSessionRuntimeFactory,
  createAgentSession,
} from '@earendil-works/pi-coding-agent'
import {
  createAgentSessionFromServices,
  createAgentSessionRuntime,
  DefaultResourceLoader,
  ModelRegistry,
  ModelRuntime,
  readStoredCredential,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent'
import type { InsightMode } from '../../src/lib/insights'
import { expandPromptTemplateText } from '../../src/lib/sessionPrompt'
import type {
  RemoteWorkspaceDescriptor,
  WorkspaceResult,
  WorkspaceStream,
} from '../remote/workspaceProtocol'
import { resolveAgentDir } from '../services/agentDir'
import { bundledThemePaths } from '../services/bundledThemes'
import { createOpenPiExtensionUIContext } from './extensionUiContext'
import { fulfillExtensionUiPending } from './extensionUiPending'
import { createImprovementExtension, ImprovementTransportClient } from './improvementExtension'
import { createInsightsExtension } from './insightsExtension'
import { unwrapSidecarIncoming } from './messageEnvelope'
import {
  createProjectMemoryExtension,
  ProjectMemoryTransportClient,
} from './projectMemoryExtension'
import { createRemotePolicyExtension } from './remotePolicyExtension'
import { createRunExtension, type RunContext } from './runExtension'
import { createRunLearningExtension, RunLearningTransportClient } from './runLearningExtension'
import { enforceIgnoreScriptsEnv } from './safePackageManager'
import { defaultCloneDir, resolveSessionAccess, type SessionAccessDecision } from './sessionAccess'
import {
  refreshSessionLock,
  releaseSessionLock,
  type SessionLockAcquireResult,
} from './sessionLock'
import { defaultBackupDir } from './sessionPreflight'
import { isStaleExtensionCtxEvent, isStaleExtensionCtxMessage } from './staleCtx'
import { createWorkspaceExtension, WorkspaceTransportClient } from './workspaceExtension'

// ─── Types ─────────────────────────────────────────────────────────────────────

import type {
  LearningContext,
  PreferredModel,
  RemotePolicyRequest,
  RemoteTurnContext,
  SessionReadyPayload,
  SidecarCommand,
  SidecarMessage,
} from './sidecarTypes'

function promptImages(images: ImageContent[] | undefined): { images: ImageContent[] } | undefined {
  return images && images.length > 0 ? { images } : undefined
}

export type { SessionReadyPayload, SidecarCommand, SidecarMessage }

// ─── State ─────────────────────────────────────────────────────────────────────

type SessionState = {
  runtime: AgentSessionRuntime
  session: Awaited<ReturnType<typeof createAgentSession>>['session']
  cwd: string
  workspaceTrusted: boolean
  access: SessionAccessDecision | null
  unsubscribe: () => void
}

let state: SessionState | null = null
let insightMode: InsightMode = 'mentor'
let _modelRuntime: ModelRuntime | null = null
let _modelRegistry: ModelRegistry | null = null
/** Advisory owner lock for the session file we currently have open (ADR-003). */
let _sessionLock: { lockPath: string; heartbeat: NodeJS.Timeout } | null = null
/**
 * Monotonic counter, bumped every time the live session is replaced.
 *
 * The sidecar runs exactly one session, so switching threads disposes the old
 * one and builds a new one. Session events carry no session identity, which
 * means an event still in flight from the disposed session gets applied to
 * whatever session is open when it lands — the new thread inherits the old
 * thread's tail. Stamping every event lets the main process drop anything
 * from a superseded session.
 */
let _sessionEpoch = 0
let _cachedResourceLoader: {
  cwd: string
  workspaceTrusted: boolean
  loader: InstanceType<typeof DefaultResourceLoader>
} | null = null
let _remoteWorkspace: RemoteWorkspaceDescriptor | null = null
let _runContext: RunContext | null = null
let _workspaceTransport: WorkspaceTransportClient
let _projectMemoryTransport: ProjectMemoryTransportClient
let _runLearningTransport: RunLearningTransportClient
let _improvementTransport: ImprovementTransportClient
let _projectMemoryEnabled = false
let _learningContext: LearningContext | null = null
let _improvementControl = false
let _preferredModel: PreferredModel | null = null
let _preferredModelError: string | null = null
let _remoteTurnContext: RemoteTurnContext | null = null
const _pendingOAuthPrompts = new Map<string, (v: string) => void>()
const _pendingRemoteApprovals = new Map<string, (approved: boolean) => void>()

// ─── Port ─────────────────────────────────────────────────────────────────────

// Align with Pi 0.75.4 supply-chain hardening: skip lifecycle scripts on every
// npm/pnpm/yarn invocation the SDK performs. Safe to call at module load.
enforceIgnoreScriptsEnv()

type ParentPort = {
  postMessage(msg: unknown): void
  on(event: 'message', listener: (message: unknown) => void): void
}

function createParentPort(): ParentPort | null {
  const electronParentPort = (process as unknown as { parentPort?: ParentPort }).parentPort
  if (electronParentPort) return electronParentPort

  if (typeof process.send !== 'function') return null
  return {
    postMessage(msg: unknown): void {
      process.send?.(msg)
    },
    on(_event: 'message', listener: (message: unknown) => void): void {
      process.on('message', listener)
    },
  }
}

const maybeParentPort = createParentPort()
if (!maybeParentPort) {
  process.stderr.write('[piSidecar] No parent port — must run as utilityProcess or Node fork\n')
  process.exit(1)
}
const parentPort: ParentPort = maybeParentPort
_workspaceTransport = new WorkspaceTransportClient((message) => parentPort.postMessage(message))
_projectMemoryTransport = new ProjectMemoryTransportClient((message) => send(message))
_runLearningTransport = new RunLearningTransportClient((message) => send(message))
_improvementTransport = new ImprovementTransportClient((message) => send(message))

// ─── Helpers ──────────────────────────────────────────────────────────────────

function send(msg: SidecarMessage): void {
  // Stamp session traffic centrally rather than at each call site, so a new
  // emitter added later can't forget to and silently reintroduce cross-thread
  // event leakage.
  if (msg.type === 'session_event' || msg.type === 'session_ready') {
    parentPort.postMessage({ ...msg, epoch: _sessionEpoch })
    return
  }
  parentPort.postMessage(msg)
}

function requestRemoteApproval(request: RemotePolicyRequest): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      _pendingRemoteApprovals.delete(request.requestId)
      resolve(false)
    }, 120_000)
    timer.unref?.()
    _pendingRemoteApprovals.set(request.requestId, (approved) => {
      clearTimeout(timer)
      _pendingRemoteApprovals.delete(request.requestId)
      resolve(approved)
    })
    send({ type: 'remote_policy_request', request })
  })
}

function denyPendingRemoteApprovals(): void {
  for (const resolve of _pendingRemoteApprovals.values()) resolve(false)
  _pendingRemoteApprovals.clear()
}

function rejectUnavailablePreferredModel(): boolean {
  if (!_preferredModelError) return false
  send({
    type: 'session_error',
    message: _preferredModelError,
    code: 'preferred_model_unavailable',
  })
  return true
}

function getAgentDir(): string {
  return resolveAgentDir()
}

/**
 * Pi 0.80.8 (Breaking Changes) replaced CreateAgentSessionOptions.authStorage +
 * modelRegistry with a single async `modelRuntime` option, and made AuthStorage
 * a private implementation detail (no longer exported). ModelRuntime now owns
 * credential storage + model catalogs together.
 *
 * This MUST stay a singleton for the sidecar's lifetime: extension-registered
 * providers (added via runtime.registerProvider() during createAgentSession →
 * bindCore) live on this instance. Recreating it drops them.
 */
async function getModelRuntime(): Promise<ModelRuntime> {
  if (_modelRuntime) return _modelRuntime
  const agentDir = getAgentDir()
  _modelRuntime = await ModelRuntime.create({
    authPath: path.join(agentDir, 'auth.json'),
    modelsPath: path.join(agentDir, 'models.json'),
  })
  return _modelRuntime
}

/**
 * ModelRegistry is now a thin synchronous compatibility facade over
 * ModelRuntime (see @earendil-works/pi-coding-agent's model-registry.d.ts —
 * "Synchronous compatibility facade exposed to extensions"). It holds no
 * state beyond a runtime reference, so rebuilding it is cheap; the runtime
 * itself is what must stay stable.
 */
async function getModelRegistry(): Promise<ModelRegistry> {
  _modelRegistry ??= new ModelRegistry(await getModelRuntime())
  return _modelRegistry
}

async function invalidateModelRegistry(): Promise<void> {
  // refresh() became async in 0.80.8 (models.json loading is async now).
  // Every caller must await this before making synchronous registry reads.
  await (await getModelRegistry()).refresh()
}

/**
 * Preset-answer AuthInteraction for set_provider_key.
 *
 * ModelRuntime.login(providerId, 'api_key', interaction) is now the only
 * persisted write path for an api-key credential (0.80.8 removed
 * AuthStorage.set()). The renderer already collected the key via its own
 * form before sending `set_provider_key`, so this interaction must not
 * round-trip back to the renderer for it — it just hands the key straight
 * back the first time ApiKeyAuth.login() calls prompt(), and no-ops on
 * everything else (checks/notifications the built-in api-key flow may emit).
 */
function buildPresetKeyAuthInteraction(apiKey: string): AuthInteraction {
  let answered = false
  return {
    async prompt(_prompt: AuthPrompt): Promise<string> {
      // Only the first prompt should get the real key; a well-behaved
      // api-key login() asks exactly once, but don't loop forever if it asks again.
      if (answered) return ''
      answered = true
      return apiKey
    },
    notify(_event: AuthEvent): void {
      // No renderer round-trip for the preset-key flow.
    },
  }
}

/**
 * Fully interactive AuthInteraction for login_provider (OAuth device-code /
 * browser flows, or an api-key flow that itself wants to prompt).
 *
 * Maps the new AuthInteraction callbacks onto the sidecar's existing
 * `provider_login_event` IPC channel and the `_pendingOAuthPrompts`
 * resolver map, so the renderer-side login UI (built against the old
 * onAuth/onProgress/onPrompt/onSelect/onDeviceCode shape) keeps working
 * without changes.
 */
function buildInteractiveAuthInteraction(requestId: string, providerId: string): AuthInteraction {
  return {
    async prompt(prompt: AuthPrompt): Promise<string> {
      if (prompt.type === 'select') {
        send({
          type: 'provider_login_event',
          requestId,
          event: {
            type: 'select',
            message: prompt.message,
            options: prompt.options.map((o) => ({ id: o.id, label: o.label })),
          },
        })
      } else {
        // 'text' | 'secret' | 'manual_code' all render as a single text prompt
        // in the existing renderer UI; it doesn't distinguish secret masking
        // today, which is a pre-existing limitation, not one this port adds.
        send({
          type: 'provider_login_event',
          requestId,
          event: { type: 'prompt', message: prompt.message, placeholder: prompt.placeholder },
        })
      }
      return new Promise<string>((resolve, reject) => {
        _pendingOAuthPrompts.set(providerId, (v) => resolve(v))
        prompt.signal?.addEventListener('abort', () => {
          _pendingOAuthPrompts.delete(providerId)
          reject(new Error('Prompt aborted'))
        })
      })
    },
    notify(event: AuthEvent): void {
      switch (event.type) {
        case 'auth_url':
          send({
            type: 'provider_login_event',
            requestId,
            event: { type: 'auth', url: event.url, instructions: event.instructions },
          })
          break
        case 'device_code':
          send({
            type: 'provider_login_event',
            requestId,
            event: {
              type: 'device_code',
              verificationUri: event.verificationUri,
              userCode: event.userCode,
              intervalSeconds: event.intervalSeconds,
              expiresInSeconds: event.expiresInSeconds,
            },
          })
          break
        case 'progress':
          send({
            type: 'provider_login_event',
            requestId,
            event: { type: 'progress', message: event.message },
          })
          break
        case 'info':
          // No dedicated 'info' bucket in the existing renderer event union;
          // surface it as progress rather than drop it silently.
          send({
            type: 'provider_login_event',
            requestId,
            event: { type: 'progress', message: event.message },
          })
          break
      }
    },
  }
}

function outputLine(level: 'info' | 'warn' | 'error', text: string): void {
  send({ type: 'output_append', line: { level, text, ts: Date.now() } })
}

function stripFrontmatter(content: string): string {
  const trimmed = content.trimStart()
  if (!trimmed.startsWith('---')) return trimmed
  const afterOpen = trimmed.slice(3)
  const closeIdx = afterOpen.indexOf('\n---')
  if (closeIdx === -1) return trimmed
  return afterOpen.slice(closeIdx + 4).trimStart()
}

function expandSkillCommandForContext(
  text: string,
  session: Awaited<ReturnType<typeof createAgentSession>>['session']
): { text: string; expanded: boolean } {
  if (!text.startsWith('/skill:')) return { text, expanded: false }
  const spaceIndex = text.indexOf(' ')
  const skillName = spaceIndex === -1 ? text.slice(7) : text.slice(7, spaceIndex)
  const args = spaceIndex === -1 ? '' : text.slice(spaceIndex + 1).trim()
  const skill = session.resourceLoader
    .getSkills()
    .skills.find((candidate) => candidate.name === skillName)
  if (!skill) return { text, expanded: false }
  const body = stripFrontmatter(fs.readFileSync(skill.filePath, 'utf-8')).trim()
  const skillBlock = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`
  return { text: args ? `${skillBlock}\n\n${args}` : skillBlock, expanded: true }
}

function slashInvocationName(text: string): string | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('/')) return null
  const name = trimmed.slice(1).split(/\s+/, 1)[0]?.trim()
  return name || null
}

function isKnownSessionSlashCommand(
  session: Awaited<ReturnType<typeof createAgentSession>>['session'],
  invocationName: string
): boolean {
  if (invocationName.startsWith('skill:')) {
    const skillName = invocationName.slice('skill:'.length)
    return session.resourceLoader.getSkills().skills.some((skill) => skill.name === skillName)
  }
  return (
    session.extensionRunner
      .getRegisteredCommands()
      .some((command) => command.invocationName === invocationName) ||
    session.promptTemplates.some((template) => template.name === invocationName)
  )
}

function sendUnsupportedSlashCommand(invocationName: string): void {
  send({
    type: 'session_event',
    event: {
      type: 'message_start',
      message: {
        role: 'custom',
        content: `/${invocationName} is not available in OpenPi. Extension commands and prompt templates are supported; TUI-only commands are hidden from the picker until they have desktop handlers.`,
        details: { level: 'warn' },
        timestamp: Date.now(),
      },
    },
  })
}

/**
 * Build the final prompt text sent to Pi SDK.
 * Always runs expansion (skill commands, then prompt templates) regardless of contextPrefix.
 */
function buildSidecarPromptText(
  text: string,
  contextPrefix: string | undefined,
  session: Awaited<ReturnType<typeof createAgentSession>>['session']
): string {
  const trimmed = text.trim()
  const prefix = contextPrefix?.trim()

  // 1. Try skill command expansion
  const skillExpanded = expandSkillCommandForContext(trimmed, session)
  if (skillExpanded.expanded) {
    return prefix ? `${prefix}\n\n${skillExpanded.text}` : skillExpanded.text
  }

  // 3. Try prompt template expansion (user-installed .md templates)
  const templateExpanded = expandPromptTemplateText(trimmed, session.promptTemplates)
  if (templateExpanded.expanded) {
    return prefix ? `${prefix}\n\n${templateExpanded.text}` : templateExpanded.text
  }

  // 4. Fall through: wrap raw text with context prefix if present
  return prefix ? `${prefix}\n\n${trimmed}` : trimmed
}

async function getResourceLoader(cwd: string, workspaceTrusted: boolean) {
  const agentDir = getAgentDir()
  // A canonical ssh:// identity must never be interpreted as a Windows path.
  // Remote project resources are supplied through the transport layer; until
  // then load only trusted local/global Pi resources here.
  const loaderCwd = _remoteWorkspace ? agentDir : cwd
  if (
    _cachedResourceLoader &&
    _cachedResourceLoader.cwd === loaderCwd &&
    _cachedResourceLoader.workspaceTrusted === workspaceTrusted
  ) {
    return _cachedResourceLoader.loader
  }

  const fileSettingsManager = SettingsManager.create(loaderCwd, agentDir)
  const settingsManager =
    workspaceTrusted && !_remoteWorkspace
      ? fileSettingsManager
      : SettingsManager.inMemory(fileSettingsManager.getGlobalSettings())
  // When the workspace is not yet trusted, project-local extensions (.pi/extensions)
  // are blocked by noExtensions=true — they're unknown third-party code.
  // Global extensions (~/.pi/agent/extensions) are the user's own trusted code and
  // MUST always load regardless of workspace trust (e.g. copilot-provider.ts registers
  // the github-copilot provider; blocking it causes "No API key found" errors).
  //
  // We pass agentDir (not agentDir/extensions) as the additional path. The SDK's
  // collectPackageResources treats the path as a "package root" and scans for an
  // extensions/ subdirectory inside it — exactly what we need. If we passed
  // agentDir/extensions directly it would look for extensions/extensions/ (wrong),
  // fall back to adding the directory itself, and loadExtension would fail trying
  // to jiti.import() a directory.
  const noExtensions = !workspaceTrusted
  const loader = new DefaultResourceLoader({
    cwd: loaderCwd,
    agentDir,
    settingsManager,
    noExtensions,
    additionalExtensionPaths: noExtensions ? [agentDir] : [],
    additionalThemePaths: bundledThemePaths(),
    extensionFactories: [
      createInsightsExtension(() => insightMode),
      createRunExtension(
        () => _runContext,
        (event) => {
          send({ type: 'run_control', event })
          if (event.type === 'outcome') _runContext = null
        }
      ),
      createWorkspaceExtension(() => _remoteWorkspace, _workspaceTransport),
      createProjectMemoryExtension(() => _projectMemoryEnabled, _projectMemoryTransport),
      createRunLearningExtension(
        () => _learningContext,
        async (submission) => {
          try {
            await _runLearningTransport.submit(submission)
          } finally {
            _learningContext = null
          }
        }
      ),
      createRemotePolicyExtension(() => _remoteTurnContext, requestRemoteApproval),
      createImprovementExtension(() => _improvementControl, _improvementTransport),
    ],
    noContextFiles: Boolean(_remoteWorkspace),
  })
  try {
    await loader.reload()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    outputLine(
      'warn',
      `[packages] One or more Pi packages failed to install and were skipped: ${msg}`
    )
  }
  _cachedResourceLoader = { cwd: loaderCwd, workspaceTrusted, loader }
  return loader
}

// ─── Session management ────────────────────────────────────────────────────────

/** Heartbeat cadence. Must be well under sessionLock's DEFAULT_STALE_MS. */
const SESSION_LOCK_HEARTBEAT_MS = 30_000

function remoteSessionDir(workspaceIdentity: string): string {
  const safePath = `--${workspaceIdentity.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`
  return path.join(resolveAgentDir(), 'sessions', safePath)
}

function dropSessionLock(): void {
  if (!_sessionLock) return
  clearInterval(_sessionLock.heartbeat)
  releaseSessionLock(_sessionLock.lockPath)
  _sessionLock = null
}

/**
 * Adopt a lock already acquired by resolveSessionAccess() and start its
 * heartbeat, so the lock we hold always matches the file we actually opened.
 *
 * The lock is advisory: terminal Pi doesn't participate. What resolves a real
 * conflict is the access decision (detached copy), not this lock — see
 * sessionAccess.ts and ADR-005 on not overstating what a mechanism enforces.
 */
function adoptSessionLock(result: SessionLockAcquireResult | null): void {
  if (!result?.acquired) return
  const heartbeat = setInterval(() => {
    refreshSessionLock(result.lockPath)
  }, SESSION_LOCK_HEARTBEAT_MS)
  // Never hold the sidecar's event loop open just for a heartbeat.
  heartbeat.unref?.()
  _sessionLock = { lockPath: result.lockPath, heartbeat }
}

/** How long to wait for an aborted thread to come to rest before moving on. */
const SETTLE_TIMEOUT_MS = 5_000

/**
 * Bring a session to rest before it is disposed.
 *
 * Best-effort on purpose: this runs on the path that opens the thread the user
 * just asked for, so a session that refuses to settle must not block them.
 * We abort, wait briefly, then proceed regardless — a stuck outgoing thread
 * costs a leaked stream; blocking here would cost the user their click.
 */
async function settleSessionBeforeSwitch(
  session: Awaited<ReturnType<typeof createAgentSession>>['session']
): Promise<void> {
  try {
    const streaming =
      (session.agent as unknown as { state?: { isStreaming?: boolean } }).state?.isStreaming ??
      false
    if (!streaming) return
    await session.abort()
    await Promise.race([
      session.agent.waitForIdle(),
      new Promise((resolve) => setTimeout(resolve, SETTLE_TIMEOUT_MS)),
    ])
  } catch {
    // Never let a failure to settle block opening the requested thread.
  }
}

function prepareSessionReplacement(): void {
  _sessionEpoch += 1
  _remoteTurnContext = null
  denyPendingRemoteApprovals()
  _workspaceTransport.rejectAll('SSH workspace session was replaced before the operation completed')
  _projectMemoryTransport.rejectAll('Project memory session was replaced before recall completed')
  _runLearningTransport.rejectAll('Run learning session was replaced before submission completed')
  _improvementTransport.rejectAll(
    'Self-improvement session was replaced before the request completed'
  )
}

/**
 * Build the SDK runtime around OpenPi's already-authoritative services.
 *
 * The sidecar still owns trust, resource provenance, and session-file access
 * decisions. AgentSessionRuntime owns replacement and rebind sequencing once a
 * session has passed those gates.
 */
async function createSidecarRuntime(options: {
  cwd: string
  agentDir: string
  sessionManager: SessionManager
  modelRuntime: ModelRuntime
  settingsManager: SettingsManager
  resourceLoader: InstanceType<typeof DefaultResourceLoader>
}): Promise<AgentSessionRuntime> {
  const createRuntime: CreateAgentSessionRuntimeFactory = async ({
    cwd,
    sessionManager,
    sessionStartEvent,
  }) => {
    const services: AgentSessionServices = {
      cwd,
      agentDir: options.agentDir,
      modelRuntime: options.modelRuntime,
      settingsManager: options.settingsManager,
      resourceLoader: options.resourceLoader,
      diagnostics: [],
    }
    const result = await createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
    })
    return { ...result, services, diagnostics: services.diagnostics }
  }

  return createAgentSessionRuntime(createRuntime, {
    cwd: options.cwd,
    agentDir: options.agentDir,
    sessionManager: options.sessionManager,
  })
}

async function bindSidecarSession(
  session: Awaited<ReturnType<typeof createAgentSession>>['session']
): Promise<() => void> {
  const extensionUiSinks = {
    sessionEvent: (event: Record<string, unknown>) => {
      send({ type: 'session_event', event })
    },
    postExtensionUiRequest: (
      request: import('../../src/lib/extensionUiTypes').ExtensionUiRequest
    ) => {
      send({ type: 'extension_ui_request', request })
    },
  }

  try {
    await session.bindExtensions({
      uiContext: createOpenPiExtensionUIContext(extensionUiSinks),
      mode: 'rpc',
      commandContextActions: {
        waitForIdle: () => session.agent.waitForIdle(),
        newSession: async () => ({ cancelled: true }),
        fork: async () => ({ cancelled: true }),
        navigateTree: async () => ({ cancelled: true }),
        switchSession: async () => ({ cancelled: true }),
        reload: async () => {
          await session.reload()
        },
      },
      onError: (err) => {
        const msg = err.error
        if (isStaleExtensionCtxMessage(msg)) return
        outputLine('error', `[extension] ${err.extensionPath} (${err.event}): ${msg}`)
      },
    })
  } catch (err) {
    outputLine(
      'error',
      `[openpi] bindExtensions failed: ${err instanceof Error ? err.message : String(err)}`
    )
  }

  return session.subscribe((event: AgentSessionEvent) => {
    if (isStaleExtensionCtxEvent(event)) return

    send({ type: 'session_event', event: event as Record<string, unknown> })

    const ev = event as {
      type: string
      success?: boolean
      finalError?: string
      errorMessage?: string
      message?: string
    }

    if (ev.type === 'agent_end') send({ type: 'session_index_updated' })
    if (ev.type === 'agent_settled') {
      _learningContext = null
      _remoteTurnContext = null
    }

    if (ev.type === 'extension_error') {
      const extErr = ev as { extensionPath?: string; event?: string; error?: string }
      outputLine(
        'error',
        `[extension] ${extErr.extensionPath ?? 'unknown'} (${extErr.event ?? 'error'}): ${extErr.error ?? 'extension error'}`
      )
    }
    if (ev.type === 'auto_retry_end' && ev.success === false)
      outputLine('warn', `[retry] ${ev.finalError ?? 'Auto-retry failed'}`)
    if (ev.type === 'compaction_end' && ev.errorMessage)
      outputLine('error', `[compaction] ${ev.errorMessage}`)
  })
}

function sendSessionReady(
  session: Awaited<ReturnType<typeof createAgentSession>>['session'],
  cwd: string,
  requestId: string | undefined,
  access: SessionAccessDecision | null,
  requestedSessionFile: string | null
): void {
  const model = session.model as
    | { id: string; name: string; provider: string; reasoning?: boolean; contextWindow?: number }
    | undefined
  const payload: SessionReadyPayload = {
    cwd,
    sessionFile: session.sessionFile ?? null,
    sessionId: session.sessionId ?? null,
    sessionName: requestedSessionFile ? null : null,
    model: model
      ? {
          id: model.id,
          name: model.name,
          provider: model.provider,
          reasoning: model.reasoning ?? false,
          contextWindow: model.contextWindow ?? 0,
        }
      : null,
    thinkingLevel: (session.thinkingLevel as string | undefined) ?? null,
    access: access
      ? {
          mode: access.mode,
          requestedSessionFile: access.requestedPath,
          reasons: access.reasons,
          messages: access.messages,
        }
      : { mode: 'read-write', requestedSessionFile: null, reasons: [], messages: [] },
  }
  send({ type: 'session_ready', requestId, payload })
}

async function startSession(
  cwd: string,
  opts: {
    sessionFile?: string
    forkEntryId?: string
    requestId?: string
    workspaceTrusted?: boolean
    remoteWorkspace?: RemoteWorkspaceDescriptor
    preferredModel?: PreferredModel
  } = {}
): Promise<void> {
  // Anything still in flight from here on belongs to a session the user has
  // moved on from. Bump first so late events are already stale by the time
  // teardown starts.
  prepareSessionReplacement()

  // Dispose previous runtime after the best-effort settle. The SDK runtime
  // emits session_shutdown and invalidates extension contexts in order.
  if (state) {
    // Settle the outgoing thread before tearing it down. Switching mid-response
    // used to dispose a session with a live model stream and in-flight tool
    // calls still attached to it; those then completed against a disposed
    // session. Abort, then wait for the agent loop to actually come to rest.
    await settleSessionBeforeSwitch(state.session)
    state.unsubscribe()
    await state.runtime.dispose()
    state = null
  }

  _remoteWorkspace = opts.remoteWorkspace ?? null
  // Pi requires an actual local cwd for session and prompt machinery. This
  // empty, per-worker directory is never a workspace mirror: the trusted
  // transport extension intercepts every filesystem and shell tool call.
  const runtimeCwd = _remoteWorkspace ? _remoteWorkspace.virtualCwd : cwd
  if (_remoteWorkspace) fs.mkdirSync(runtimeCwd, { recursive: true })
  const agentDir = getAgentDir()
  const modelRuntime = await getModelRuntime()
  const fileSettingsManager = SettingsManager.create(_remoteWorkspace ? agentDir : cwd, agentDir)
  const workspaceTrusted = opts.workspaceTrusted ?? false
  const settingsManager =
    workspaceTrusted && !_remoteWorkspace
      ? fileSettingsManager
      : SettingsManager.inMemory(fileSettingsManager.getGlobalSettings())
  // ADR-003: never open a shared session file blind. resolveSessionAccess()
  // runs the format-version preflight and takes the advisory owner lock, and
  // returns what we may actually open — falling back to a detached copy when
  // the requested file is unsafe to write, rather than detecting the conflict
  // and then racing anyway.
  let openPath = opts.sessionFile
  let access: SessionAccessDecision | null = null
  if (opts.sessionFile) {
    dropSessionLock()
    access = resolveSessionAccess(opts.sessionFile, {
      backupDir: defaultBackupDir(agentDir),
      cloneDir: defaultCloneDir(agentDir),
    })
    for (const message of access.messages) {
      outputLine(access.mode === 'read-write' ? 'info' : 'warn', message)
    }
    if (access.mode === 'blocked') {
      send({
        type: 'session_error',
        requestId: opts.requestId,
        message: access.messages.join(' '),
        code: 'session_access_blocked',
      })
      return
    }
    openPath = access.openPath ?? opts.sessionFile
    adoptSessionLock(access.lock)
  } else {
    dropSessionLock()
  }

  let sessionManager = openPath
    ? SessionManager.open(openPath, undefined, runtimeCwd)
    : _remoteWorkspace
      ? SessionManager.create(runtimeCwd, remoteSessionDir(cwd))
      : SessionManager.create(runtimeCwd)

  if (opts.sessionFile && opts.forkEntryId) {
    const branchedSessionFile = sessionManager.createBranchedSession(opts.forkEntryId)
    if (branchedSessionFile) {
      sessionManager = SessionManager.open(branchedSessionFile, undefined, runtimeCwd)
    }
  }

  const resourceLoader = await getResourceLoader(cwd, workspaceTrusted)

  const runtime = await createSidecarRuntime({
    cwd: runtimeCwd,
    agentDir,
    sessionManager,
    modelRuntime,
    settingsManager,
    resourceLoader,
  })
  const { session } = runtime

  if (opts.preferredModel) _preferredModel = opts.preferredModel
  if (_preferredModel) {
    const preferred = (await getModelRegistry()).find(
      _preferredModel.provider,
      _preferredModel.modelId
    )
    if (preferred) {
      if (
        session.model?.provider !== _preferredModel.provider ||
        session.model.id !== _preferredModel.modelId
      ) {
        await session.setModel(preferred)
      }
      _preferredModelError = null
    } else {
      _preferredModelError = `The preferred model ${_preferredModel.provider}/${_preferredModel.modelId} is unavailable. Choose another enabled model before sending.`
      send({
        type: 'session_error',
        message: _preferredModelError,
        code: 'preferred_model_unavailable',
      })
    }
  }

  const unsubscribe = await bindSidecarSession(session)

  state = { runtime, session, cwd, workspaceTrusted, access, unsubscribe }
  sendSessionReady(session, cwd, opts.requestId, access, opts.sessionFile ?? null)
}

// ─── Command handler ────────────────────────────────────────────────────────────

parentPort.on('message', (message) => {
  const incoming = unwrapSidecarIncoming(message)
  if (
    incoming &&
    typeof incoming === 'object' &&
    ((incoming as { type?: string }).type === 'workspace_result' ||
      (incoming as { type?: string }).type === 'workspace_stream')
  ) {
    _workspaceTransport.receive(incoming as WorkspaceResult | WorkspaceStream)
    return
  }
  if (
    incoming &&
    typeof incoming === 'object' &&
    (incoming as { type?: string }).type === 'remote_policy_response'
  ) {
    const response = incoming as Extract<SidecarCommand, { type: 'remote_policy_response' }>
    _pendingRemoteApprovals.get(response.requestId)?.(response.approved)
    return
  }
  if (
    incoming &&
    typeof incoming === 'object' &&
    (incoming as { type?: string }).type === 'improvement_result'
  ) {
    const result = incoming as Extract<SidecarCommand, { type: 'improvement_result' }>
    _improvementTransport.receive(result.requestId, result.text, result.error)
    return
  }
  if (
    incoming &&
    typeof incoming === 'object' &&
    (incoming as { type?: string }).type === 'run_learning_result'
  ) {
    const result = incoming as Extract<SidecarCommand, { type: 'run_learning_result' }>
    _runLearningTransport.receive(result.requestId, result.error)
    return
  }
  if (
    incoming &&
    typeof incoming === 'object' &&
    (incoming as { type?: string }).type === 'project_memory_result'
  ) {
    const result = incoming as Extract<SidecarCommand, { type: 'project_memory_result' }>
    _projectMemoryTransport.receive(result.requestId, result.matches, result.error)
    return
  }
  const cmd = incoming as SidecarCommand
  void handleCommand(cmd).catch((err) => {
    send({
      type: 'error',
      requestId: cmd && typeof cmd === 'object' && 'requestId' in cmd ? cmd.requestId : undefined,
      message: err instanceof Error ? err.message : String(err),
    })
  })
})

async function handleCommand(cmd: SidecarCommand): Promise<void> {
  switch (cmd.type) {
    case 'start_session': {
      try {
        _improvementControl = cmd.improvementControl === true
        if (cmd.environment) {
          for (const [key, value] of Object.entries(cmd.environment)) process.env[key] = value
        }
        await startSession(cmd.cwd, {
          sessionFile: cmd.sessionFile,
          forkEntryId: cmd.forkEntryId,
          requestId: cmd.requestId,
          workspaceTrusted: cmd.workspaceTrusted,
          remoteWorkspace: cmd.remoteWorkspace,
          preferredModel: cmd.preferredModel,
        })
      } catch (err) {
        send({
          type: 'session_error',
          requestId: cmd.requestId,
          message: err instanceof Error ? err.message : String(err),
        })
      }
      break
    }

    case 'set_insight_mode': {
      insightMode = cmd.mode
      break
    }

    case 'set_project_memory': {
      _projectMemoryEnabled = cmd.enabled
      break
    }

    case 'set_learning_context': {
      _learningContext = cmd.context
      break
    }

    case 'set_improvement_control': {
      _improvementControl = cmd.enabled
      break
    }

    case 'prompt': {
      if (!state) return
      _remoteTurnContext = cmd.origin ?? null
      if (rejectUnavailablePreferredModel()) return
      if (cmd.intent === 'run') _runContext = cmd.runContext ?? null
      const trimmed = cmd.text.trim()
      const invocationName = slashInvocationName(trimmed)
      if (invocationName) {
        if (!isKnownSessionSlashCommand(state.session, invocationName)) {
          sendUnsupportedSlashCommand(invocationName)
          break
        }
        await state.session.prompt(trimmed, promptImages(cmd.images))
      } else {
        const promptText = buildSidecarPromptText(cmd.text, cmd.contextPrefix, state.session)
        await state.session.prompt(promptText, promptImages(cmd.images))
      }
      break
    }

    case 'steer': {
      if (!state) return
      if (cmd.origin) _remoteTurnContext = cmd.origin
      if (rejectUnavailablePreferredModel()) return
      const steerText = buildSidecarPromptText(cmd.text, cmd.contextPrefix, state.session)
      await state.session.steer(steerText, cmd.images)
      break
    }

    case 'follow_up': {
      if (!state) return
      if (cmd.origin) _remoteTurnContext = cmd.origin
      if (rejectUnavailablePreferredModel()) return
      const followUpText = buildSidecarPromptText(cmd.text, cmd.contextPrefix, state.session)
      await state.session.followUp(followUpText, cmd.images)
      break
    }

    case 'list_prompt_templates': {
      const cwd = cmd.cwd ?? state?.cwd ?? process.cwd()
      const workspaceTrusted = cmd.workspaceTrusted ?? false
      const loader = await getResourceLoader(cwd, workspaceTrusted)
      const prompts = loader.getPrompts().prompts.map((prompt) => ({
        name: prompt.name,
        description: prompt.description,
        argHint: prompt.argumentHint,
      }))
      send({ type: 'prompt_templates_result', requestId: cmd.requestId, prompts })
      break
    }

    case 'list_slash_commands': {
      if (!state) {
        send({ type: 'slash_commands_result', requestId: cmd.requestId, commands: [] })
        break
      }
      const session = state.session
      const commands: Array<{
        name: string
        description: string
        argHint?: string
        source: 'builtin' | 'extension' | 'prompt' | 'skill'
      }> = []

      for (const command of session.extensionRunner.getRegisteredCommands()) {
        commands.push({
          name: command.invocationName,
          description: command.description ?? '',
          source: 'extension',
        })
      }
      for (const template of session.promptTemplates) {
        commands.push({
          name: template.name,
          description: template.description ?? '',
          argHint: template.argumentHint,
          source: 'prompt',
        })
      }

      send({ type: 'slash_commands_result', requestId: cmd.requestId, commands })
      break
    }

    case 'list_skills': {
      const cwd = cmd.cwd ?? state?.cwd ?? process.cwd()
      const workspaceTrusted = cmd.workspaceTrusted ?? false
      const loader = await getResourceLoader(cwd, workspaceTrusted)
      const skills = loader.getSkills().skills.map((skill) => ({
        name: skill.name,
        description: skill.description,
        path: skill.baseDir,
        scope: skill.sourceInfo.scope === 'project' ? 'project' : 'user',
        tags: [],
      }))
      send({ type: 'skills_result', requestId: cmd.requestId, skills })
      break
    }

    case 'read_skill_file': {
      const cwd = cmd.cwd ?? state?.cwd ?? process.cwd()
      const workspaceTrusted = cmd.workspaceTrusted ?? false
      const loader = await getResourceLoader(cwd, workspaceTrusted)
      const requested = path.resolve(cmd.path)
      const skill = loader
        .getSkills()
        .skills.find((candidate) => path.resolve(candidate.filePath) === requested)
      if (!skill) {
        send({ type: 'skill_file_result', requestId: cmd.requestId, content: null })
        break
      }
      try {
        send({
          type: 'skill_file_result',
          requestId: cmd.requestId,
          content: fs.readFileSync(skill.filePath, 'utf-8'),
        })
      } catch {
        send({ type: 'skill_file_result', requestId: cmd.requestId, content: null })
      }
      break
    }

    case 'abort': {
      _workspaceTransport.rejectAll('SSH workspace operations were cancelled by Stop Agent')
      _projectMemoryTransport.rejectAll('Project memory recall was cancelled by Stop Agent')
      _runLearningTransport.rejectAll('Run learning submission was cancelled by Stop Agent')
      _improvementTransport.rejectAll('Self-improvement request was cancelled by Stop Agent')
      _learningContext = null
      _remoteTurnContext = null
      denyPendingRemoteApprovals()
      if (!state) return
      await state.session.abort()
      break
    }

    case 'execute_bash': {
      if (!state) {
        send({ type: 'bash_result', requestId: cmd.requestId, result: null })
        return
      }
      const result = await state.session.executeBash(cmd.command, undefined, {
        excludeFromContext: cmd.excludeFromContext,
      })
      send({ type: 'bash_result', requestId: cmd.requestId, result })
      break
    }

    case 'set_model': {
      if (!state) return
      const model = (await getModelRegistry()).find(cmd.provider, cmd.modelId)
      if (!model) {
        const message = `The selected model ${cmd.provider}/${cmd.modelId} is unavailable in this session.`
        if (cmd.requestId)
          send({ type: 'model_set_result', requestId: cmd.requestId, ok: false, message })
        else send({ type: 'session_error', message, code: 'model_unavailable' })
        return
      }
      if (
        state.session.model?.provider !== cmd.provider ||
        state.session.model.id !== cmd.modelId
      ) {
        await state.session.setModel(model)
      }
      _preferredModel = { provider: cmd.provider, modelId: cmd.modelId }
      _preferredModelError = null
      if (cmd.requestId) {
        send({
          type: 'model_set_result',
          requestId: cmd.requestId,
          ok: true,
          model: {
            id: model.id,
            name: model.name,
            provider: model.provider,
            reasoning: model.reasoning ?? false,
            contextWindow: model.contextWindow ?? 0,
          },
        })
      }
      break
    }

    case 'set_thinking': {
      if (!state) return
      state.session.setThinkingLevel(
        cmd.level as Parameters<typeof state.session.setThinkingLevel>[0]
      )
      break
    }

    case 'set_session_name': {
      if (!state) return
      state.session.setSessionName(cmd.name)
      break
    }

    case 'get_session_info': {
      if (!state) {
        send({
          type: 'session_info_result',
          requestId: cmd.requestId,
          info: {
            sessionFile: null,
            sessionId: null,
            sessionName: null,
            model: null,
            thinkingLevel: null,
            messageCount: 0,
            contextUsagePercent: null,
            contextTokens: null,
            contextWindow: null,
          },
        })
        break
      }
      const session = state.session
      let stats: ReturnType<typeof session.getSessionStats> | null = null
      try {
        stats = session.getSessionStats()
      } catch (error) {
        outputLine(
          'warn',
          `[stats] unable to calculate session totals: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
        )
      }
      const ctx = stats?.contextUsage ?? session.getContextUsage()
      const model = session.model as
        | {
            id: string
            name: string
            provider: string
            reasoning?: boolean
            contextWindow?: number
          }
        | undefined
      const messages = (session.agent as { state?: { messages?: unknown[] } }).state?.messages ?? []
      send({
        type: 'session_info_result',
        requestId: cmd.requestId,
        info: {
          sessionFile: stats?.sessionFile ?? session.sessionFile ?? null,
          sessionId: stats?.sessionId ?? session.sessionId ?? null,
          sessionName: session.sessionName ?? null,
          model: model
            ? {
                id: model.id,
                name: model.name,
                provider: model.provider,
                reasoning: model.reasoning ?? false,
                contextWindow: model.contextWindow ?? 0,
              }
            : null,
          thinkingLevel: (session.thinkingLevel as string | undefined) ?? null,
          messageCount: messages.length,
          contextUsagePercent: ctx?.percent ?? null,
          contextTokens: ctx?.tokens ?? null,
          contextWindow: ctx?.contextWindow ?? null,
        },
      })
      break
    }

    case 'compact': {
      if (!state) {
        send({
          type: 'error',
          requestId: cmd.requestId,
          message: 'No active session',
        })
        break
      }
      // Pi SDK's session.compact() emits `compaction_start` and
      // `compaction_end` events. The session event bridge already
      // forwards them to the renderer, so the UI updates naturally.
      try {
        await state.session.compact(cmd.customInstructions)
      } catch (err) {
        send({
          type: 'error',
          requestId: cmd.requestId,
          message: err instanceof Error ? err.message : String(err),
        })
      }
      break
    }

    case 'reload_session': {
      if (!state) {
        send({
          type: 'error',
          requestId: cmd.requestId,
          message: 'No active session',
        })
        break
      }
      // /reload triggers an SDK session.reload() which invalidates all
      // extension ctxs. pi-task captures `pi` (ExtensionAPI) in its background
      // polling closure, so in-flight async work calls `pi.sendMessage` on
      // a stale ctx and throws "this extension ctx is stale...".
      //
      // The safe path is a runtime-owned replacement. AgentSessionRuntime
      // emits shutdown, tears down the old extension runner, opens the same
      // session file, and invokes our rebind hook for the new session.
      try {
        const previous = state
        const sessionFile = previous.session.sessionFile
        if (!sessionFile) {
          await startSession(previous.cwd, {
            requestId: cmd.requestId,
            workspaceTrusted: previous.workspaceTrusted,
          })
          break
        }
        prepareSessionReplacement()
        await settleSessionBeforeSwitch(previous.session)
        previous.unsubscribe()
        state = null
        let rebound: (() => void) | null = null
        previous.runtime.setRebindSession(async (nextSession) => {
          rebound = await bindSidecarSession(nextSession)
        })
        const result = await previous.runtime.switchSession(sessionFile)
        if (result.cancelled) {
          const unsubscribe = await bindSidecarSession(previous.session)
          state = { ...previous, unsubscribe }
          sendSessionReady(
            previous.session,
            previous.cwd,
            cmd.requestId,
            previous.access,
            sessionFile
          )
          break
        }
        const session = previous.runtime.session
        state = {
          ...previous,
          session,
          unsubscribe: rebound ?? (() => {}),
        }
        sendSessionReady(session, previous.cwd, cmd.requestId, previous.access, sessionFile)
      } catch (err) {
        send({
          type: 'error',
          requestId: cmd.requestId,
          message: err instanceof Error ? err.message : String(err),
        })
      }
      break
    }

    case 'copy_last_assistant_text': {
      if (!state) {
        send({
          type: 'error',
          requestId: cmd.requestId,
          message: 'No active session',
        })
        break
      }
      const text = state.session.getLastAssistantText() ?? null
      send({
        type: 'last_assistant_text_result',
        requestId: cmd.requestId,
        text,
      })
      break
    }

    case 'fork_session': {
      if (!state) return

      // Resolve the fork entry ID.
      //
      // During live streaming, sessionEvents.ts assigns synthetic display IDs
      // ("u-{timestampMs}" for user messages, "a-{timestampMs}" for assistant)
      // because the Pi SDK's message_start event does not include the real
      // session entry ID. These synthetic IDs are NOT valid Pi session entry IDs
      // and cause "Entry not found" errors inside createBranchedSession().
      //
      // Resolution strategy: extract the encoded Unix timestamp from the synthetic
      // ID and find the matching session entry via sessionManager.getEntries().
      // By the time the user can click Fork, message_end has fired and
      // sessionManager.appendMessage() has persisted the entry — so getEntries()
      // will contain the real entry with the correct timestamp.
      let forkEntryId = cmd.entryId
      const syntheticMatch = /^[ua]-(-?\d+)$/.exec(cmd.entryId)
      if (syntheticMatch) {
        const timestampMs = Number(syntheticMatch[1])
        const entries = state.session.sessionManager.getEntries()
        const match = entries.find((e) => {
          if (e.type !== 'message') return false
          const msg = e.message as { timestamp?: number }
          return typeof msg.timestamp === 'number' && msg.timestamp === timestampMs
        })
        if (!match) {
          throw new Error(
            `Cannot fork: no session entry found with timestamp ${timestampMs} (id: ${cmd.entryId}). The message may still be streaming.`
          )
        }
        forkEntryId = match.id
      }

      const previous = state
      const sessionFile = previous.session.sessionFile
      if (!sessionFile) {
        send({
          type: 'error',
          requestId: cmd.requestId,
          message: 'Cannot fork a session without a session file',
        })
        break
      }
      prepareSessionReplacement()
      await settleSessionBeforeSwitch(previous.session)
      previous.unsubscribe()
      state = null
      let rebound: (() => void) | null = null
      previous.runtime.setRebindSession(async (nextSession) => {
        rebound = await bindSidecarSession(nextSession)
      })
      const result = await previous.runtime.fork(forkEntryId, { position: 'at' })
      if (result.cancelled) {
        const unsubscribe = await bindSidecarSession(previous.session)
        state = { ...previous, unsubscribe }
        sendSessionReady(
          previous.session,
          previous.cwd,
          cmd.requestId,
          previous.access,
          sessionFile
        )
        break
      }
      const session = previous.runtime.session
      state = {
        ...previous,
        session,
        unsubscribe: rebound ?? (() => {}),
      }
      sendSessionReady(session, previous.cwd, cmd.requestId, previous.access, sessionFile)
      break
    }

    case 'get_stats': {
      if (!state) {
        send({
          type: 'stats_result',
          requestId: cmd.requestId,
          stats: {
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            cost: 0,
            contextUsagePercent: null,
            contextTokens: null,
            contextWindow: null,
            sessionFile: null,
            sessionId: null,
            isStreaming: false,
          },
        })
        return
      }
      // Use the Pi SDK's authoritative pre-computed stats —
      // do NOT manually sum from agent.state.messages (wrong data source).
      let sdkStats: ReturnType<typeof state.session.getSessionStats> | null = null
      let statsError: string | null = null
      try {
        sdkStats = state.session.getSessionStats()
      } catch (error) {
        statsError = error instanceof Error ? error.message : String(error)
        outputLine(
          'warn',
          `[stats] unable to calculate session totals: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`
        )
      }
      // contextUsage gives current context window fill (what Pi TUI shows),
      // NOT the cumulative session totals from getSessionStats().tokens.
      const ctxUsage = sdkStats?.contextUsage ?? state.session.getContextUsage()
      send({
        type: 'stats_result',
        requestId: cmd.requestId,
        stats: {
          inputTokens: sdkStats?.tokens.input ?? 0,
          outputTokens: sdkStats?.tokens.output ?? 0,
          cacheReadTokens: sdkStats?.tokens.cacheRead ?? 0,
          cacheWriteTokens: sdkStats?.tokens.cacheWrite ?? 0,
          cost: sdkStats?.cost ?? 0,
          contextUsagePercent: ctxUsage?.percent ?? null,
          contextTokens: ctxUsage?.tokens ?? null,
          contextWindow: ctxUsage?.contextWindow ?? null,
          sessionFile: sdkStats?.sessionFile ?? state.session.sessionFile ?? null,
          sessionId: sdkStats?.sessionId ?? state.session.sessionId ?? null,
          isStreaming:
            (state.session.agent as unknown as { state?: { isStreaming?: boolean } }).state
              ?.isStreaming ?? false,
          statsError,
        },
      })
      break
    }

    case 'get_models': {
      const models = await (await getModelRegistry()).getAvailable()
      const mapped = (
        models as Array<{
          id: string
          name: string
          provider: string
          reasoning?: boolean
          contextWindow?: number
        }>
      ).map((m) => ({
        id: m.id,
        name: m.name,
        provider: m.provider,
        reasoning: m.reasoning ?? false,
        contextWindow: m.contextWindow ?? 0,
      }))
      send({ type: 'models_result', requestId: cmd.requestId, models: mapped })
      break
    }

    case 'get_settings': {
      const agentDir = getAgentDir()
      const settingsManager = state
        ? SettingsManager.create(state.cwd, agentDir)
        : SettingsManager.create(agentDir, agentDir)
      const global = settingsManager.getGlobalSettings()
      const project = state ? settingsManager.getProjectSettings() : {}
      const effective = { ...global, ...project }
      send({
        type: 'settings_result',
        requestId: cmd.requestId,
        result: { global, project, effective },
      })
      break
    }

    case 'save_settings': {
      const agentDir = getAgentDir()
      const settingsPath =
        cmd.scope === 'global'
          ? path.join(agentDir, 'settings.json')
          : path.join(state?.cwd ?? agentDir, '.pi', 'settings.json')
      fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
      fs.writeFileSync(settingsPath, `${JSON.stringify(cmd.settings, null, 2)}\n`, 'utf-8')
      // Reload resource loader cache after settings change
      _cachedResourceLoader = null
      break
    }

    case 'get_default_project_trust': {
      if (!state) {
        send({
          type: 'default_project_trust_result',
          requestId: cmd.requestId,
          defaultProjectTrust: 'ask',
        })
        break
      }
      const agentDir = getAgentDir()
      const settingsManager = SettingsManager.create(state.cwd, agentDir)
      const value = settingsManager.getDefaultProjectTrust()
      send({
        type: 'default_project_trust_result',
        requestId: cmd.requestId,
        defaultProjectTrust: value,
      })
      break
    }

    case 'set_default_project_trust': {
      if (!state) return
      const agentDir = getAgentDir()
      const settingsManager = SettingsManager.create(state.cwd, agentDir)
      settingsManager.setDefaultProjectTrust(cmd.defaultProjectTrust)
      break
    }

    case 'get_providers': {
      const registry = await getModelRegistry()
      const allModels = registry.getAll() as Array<{ provider: string }>
      const providerModelCounts = new Map<string, number>()
      for (const m of allModels) {
        providerModelCounts.set(m.provider, (providerModelCounts.get(m.provider) ?? 0) + 1)
      }
      const authPath = path.join(getAgentDir(), 'auth.json')
      const providers = []
      for (const [providerId, count] of providerModelCounts) {
        const status = registry.getProviderAuthStatus(providerId)
        const displayName = registry.getProviderDisplayName(providerId)
        // readStoredCredential is the retained one-off *synchronous* read helper
        // now that AuthStorage itself is a private implementation detail (0.80.8+).
        const cred = readStoredCredential(providerId, authPath)
        const credentialType =
          cred?.type === 'oauth'
            ? 'oauth'
            : cred?.type === 'api_key'
              ? 'api_key'
              : status.source === 'environment'
                ? 'env'
                : undefined
        providers.push({
          id: providerId,
          displayName,
          configured: status.configured,
          modelCount: count,
          source: status.source,
          credentialType,
        })
      }
      send({ type: 'providers_result', requestId: cmd.requestId, providers })
      break
    }

    case 'set_provider_key': {
      // AuthStorage.set() is gone in 0.80.8; ModelRuntime.login(providerId,
      // 'api_key', interaction) is the persisted write path now. The key is
      // already known (renderer collected it), so hand it back via a
      // preset-answer interaction rather than round-tripping a prompt.
      const runtime = await getModelRuntime()
      await runtime.login(cmd.provider, 'api_key', buildPresetKeyAuthInteraction(cmd.apiKey))
      await invalidateModelRegistry()
      break
    }

    case 'remove_provider_key': {
      // logout() is the persisted removal path. (removeRuntimeApiKey() is
      // explicitly non-persisted per model-runtime.d.ts — runtime-only override.)
      await (await getModelRuntime()).logout(cmd.provider)
      await invalidateModelRegistry()
      break
    }

    case 'invalidate_models': {
      await invalidateModelRegistry()
      break
    }

    case 'login_provider': {
      try {
        const runtime = await getModelRuntime()
        // sidecarTypes.ts's login_provider command doesn't carry an AuthType
        // (pre-dates the 0.80.8 login() signature). Auto-detect from the
        // provider's registered auth methods, preferring OAuth when a
        // provider offers both — matches prior UX where OAuth was the primary
        // "login" action and api-key was a separate "set key" field.
        const provider = runtime.getProvider(cmd.providerId)
        const authType: AuthType = provider?.auth.oauth ? 'oauth' : 'api_key'
        await runtime.login(
          cmd.providerId,
          authType,
          buildInteractiveAuthInteraction(cmd.requestId, cmd.providerId)
        )
        await invalidateModelRegistry()
        send({ type: 'provider_login_event', requestId: cmd.requestId, event: { type: 'success' } })
      } catch (err) {
        send({
          type: 'provider_login_event',
          requestId: cmd.requestId,
          event: { type: 'error', message: err instanceof Error ? err.message : String(err) },
        })
      }
      break
    }

    case 'logout_provider': {
      await (await getModelRuntime()).logout(cmd.providerId)
      await invalidateModelRegistry()
      break
    }

    case 'resolve_provider_prompt': {
      const resolver = _pendingOAuthPrompts.get(cmd.providerId)
      if (resolver) {
        resolver(cmd.value)
        _pendingOAuthPrompts.delete(cmd.providerId)
      }
      break
    }

    case 'extension_ui_response': {
      fulfillExtensionUiPending({
        id: cmd.id,
        cancelled: cmd.cancelled,
        confirmed: cmd.confirmed,
        value: cmd.value,
      })
      break
    }

    case 'stop': {
      denyPendingRemoteApprovals()
      _workspaceTransport.rejectAll(
        'Pi sidecar stopped before the SSH workspace operation completed'
      )
      _projectMemoryTransport.rejectAll('Pi sidecar stopped before project memory recall completed')
      _runLearningTransport.rejectAll('Pi sidecar stopped before learning submission completed')
      _improvementTransport.rejectAll(
        'Pi sidecar stopped before self-improvement request completed'
      )
      _learningContext = null
      if (state) {
        state.unsubscribe()
        await state.runtime.dispose()
        state = null
      }
      // Release the advisory owner lock on clean shutdown so the next opener
      // doesn't have to wait out the staleness window (ADR-003).
      dropSessionLock()
      send({ type: 'stopped' })
      setTimeout(() => process.exit(0), 100)
      break
    }
  }
}

// ─── Boot ──────────────────────────────────────────────────────────────────────

send({ type: 'ready' })
