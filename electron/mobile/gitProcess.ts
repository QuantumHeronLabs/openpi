import { type ChildProcess, spawn } from 'node:child_process'
import { GitReadError } from './gitErrors'

export const MOBILE_GIT_MAX_STATUS_OUTPUT_BYTES = 512 * 1024
export const MOBILE_GIT_MAX_DIFF_OUTPUT_BYTES = 1024 * 1024
export const MOBILE_GIT_COMMAND_TIMEOUT_MS = 45_000

interface MobileGitOutput {
  exitCode: number | null
  stdout: Buffer
}

/** Runs a fixed Git command with a bounded stdout buffer and no inherited Git overrides. */
export function runMobileGit(
  cwd: string,
  args: readonly string[],
  maxOutputBytes: number,
  acceptedExitCodes: readonly number[] = [0],
  input?: Buffer,
  environment?: Readonly<Record<string, string>>
): Promise<MobileGitOutput> {
  let child: ChildProcess
  try {
    child = spawn('git', args, {
      cwd,
      env: mobileGitEnvironment(environment),
      stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
  } catch {
    return Promise.reject(new GitReadError('project_unavailable'))
  }
  return waitForMobileGitProcess(child, maxOutputBytes, acceptedExitCodes, input)
}

/** Collects a spawned Git child and delays failure settlement until the child exits. */
export function waitForMobileGitProcess(
  child: ChildProcess,
  maxOutputBytes: number,
  acceptedExitCodes: readonly number[] = [0],
  input?: Buffer
): Promise<MobileGitOutput> {
  return new Promise<MobileGitOutput>((resolve, reject) => {
    const chunks: Buffer[] = []
    let outputBytes = 0
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const stdout = child.stdout
    const stderr = child.stderr
    const stdin = child.stdin
    if (!stdout || !stderr) {
      suppressStreamErrors(child)
      terminate(child)
      reject(new GitReadError('project_unavailable'))
      return
    }
    let terminalError: GitReadError | undefined
    const failAfterClose = (error: GitReadError) => {
      if (settled || terminalError) return
      terminalError = error
      if (timer) clearTimeout(timer)
      terminate(child)
    }
    stdout.on('data', (chunk: Buffer) => {
      if (settled || terminalError) return
      outputBytes += chunk.byteLength
      if (outputBytes > maxOutputBytes) {
        failAfterClose(new GitReadError('file_too_large'))
        return
      }
      chunks.push(chunk)
    })
    stderr.on('data', () => undefined)
    stdout.on('error', () => failAfterClose(new GitReadError('project_unavailable')))
    stderr.on('error', () => failAfterClose(new GitReadError('project_unavailable')))
    child.on('error', () => failAfterClose(new GitReadError('project_unavailable')))
    child.once('close', (exitCode) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (terminalError) {
        reject(terminalError)
        return
      }
      if (exitCode === null || !acceptedExitCodes.includes(exitCode)) {
        reject(new GitReadError('project_unavailable'))
        return
      }
      resolve({ exitCode, stdout: Buffer.concat(chunks, outputBytes) })
    })
    if (!settled && !terminalError) {
      timer = setTimeout(
        () => failAfterClose(new GitReadError('project_unavailable')),
        MOBILE_GIT_COMMAND_TIMEOUT_MS
      )
    }
    if (input && !settled && !terminalError) {
      if (!stdin) {
        failAfterClose(new GitReadError('project_unavailable'))
        return
      }
      stdin.on('error', () => failAfterClose(new GitReadError('project_unavailable')))
      try {
        stdin.end(input)
      } catch {
        failAfterClose(new GitReadError('project_unavailable'))
      }
    }
  })
}

function terminate(child: ChildProcess): void {
  try {
    child.kill()
  } catch {
    // A process can finish between a failure and the termination request.
  }
}

function suppressStreamErrors(child: ChildProcess): void {
  child.on('error', () => undefined)
  child.stdout?.on('error', () => undefined)
  child.stderr?.on('error', () => undefined)
  child.stdin?.on('error', () => undefined)
}

function mobileGitEnvironment(overrides?: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const environment = { ...process.env }
  for (const name of Object.keys(environment))
    if (name.toUpperCase().startsWith('GIT_')) delete environment[name]
  return { ...environment, ...overrides }
}
