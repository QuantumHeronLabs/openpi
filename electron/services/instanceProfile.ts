import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'

export interface InstanceProfile {
  id: string
  candidate: boolean
  userData: string
  portNamespace: string
}

const PROFILE_RE = /^(stable|candidate-[a-z0-9-]{1,80})$/

function resolveAppDataPath(): string {
  try {
    return app.getPath('appData')
  } catch (error) {
    const appData = process.env.APPDATA
    if (appData) return appData
    throw error
  }
}

export function configureInstanceProfile(argv: readonly string[]): InstanceProfile {
  const cli = argv
    .find((value) => value.startsWith('--openpi-instance='))
    ?.slice('--openpi-instance='.length)
  const requested = cli ?? process.env.OPENPI_INSTANCE_PROFILE ?? 'stable'
  const id = PROFILE_RE.test(requested) ? requested : 'stable'
  const candidate = id !== 'stable'
  if (!candidate) return { id, candidate, userData: app.getPath('userData'), portNamespace: id }

  const userData = path.join(resolveAppDataPath(), `OpenPi-${id}`)
  const sessionData = path.join(userData, 'session-data')
  const cache = path.join(userData, 'cache')
  const logs = path.join(userData, 'logs')
  const crashDumps = path.join(userData, 'crashes')
  fs.mkdirSync(sessionData, { recursive: true })
  fs.mkdirSync(cache, { recursive: true })
  fs.mkdirSync(logs, { recursive: true })
  fs.mkdirSync(crashDumps, { recursive: true })
  app.setPath('userData', userData)
  app.setPath('sessionData', sessionData)
  app.setPath('logs', logs)
  app.setPath('crashDumps', crashDumps)
  app.commandLine.appendSwitch('disk-cache-dir', cache)
  process.env.OPENPI_AGENT_DIR = path.join(userData, 'pi-agent')
  process.env.OPENPI_INSTANCE_PROFILE = id
  process.env.OPENPI_INSTANCE_PORT_NAMESPACE = id
  return { id, candidate, userData, portNamespace: id }
}
