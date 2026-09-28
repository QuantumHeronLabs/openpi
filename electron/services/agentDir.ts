import os from 'node:os'
import path from 'node:path'

export function resolveAgentDir(): string {
  const override = process.env.OPENPI_AGENT_DIR
  return override ? path.resolve(override) : path.join(os.homedir(), '.pi', 'agent')
}
