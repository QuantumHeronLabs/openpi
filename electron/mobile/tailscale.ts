import { execFileSync, spawn } from 'node:child_process'
import os from 'node:os'

const TAILSCALE_COMMAND = process.platform === 'win32' ? 'tailscale.exe' : 'tailscale'
const ADDRESS_CACHE_MS = 15_000

interface AddressCacheDeps {
  load: () => string[]
  now: () => number
}

export class TailscaleAddressCache {
  private cached: { at: number; addresses: string[] } | null = null

  constructor(
    private readonly deps: AddressCacheDeps,
    private readonly ttlMs = ADDRESS_CACHE_MS
  ) {}

  list(force = false): string[] {
    const now = this.deps.now()
    if (!force && this.cached && now - this.cached.at < this.ttlMs)
      return [...this.cached.addresses]
    const addresses = this.deps.load()
    this.cached = { at: now, addresses: [...addresses] }
    return addresses
  }
}

function loadVerifiedTailscaleAddresses(): string[] {
  let addresses: string[] = []
  try {
    const raw = execFileSync(TAILSCALE_COMMAND, ['status', '--json'], {
      encoding: 'utf8',
      timeout: 2_000,
    })
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed) && Array.isArray(parsed.TailscaleIPs))
      addresses = parsed.TailscaleIPs.filter((value): value is string => typeof value === 'string')
  } catch {
    return []
  }
  const local = new Set(
    Object.values(os.networkInterfaces())
      .flatMap((items) => items ?? [])
      .map((item) => item.address)
  )
  return addresses.filter((address) => local.has(address))
}

const addressCache = new TailscaleAddressCache({
  load: loadVerifiedTailscaleAddresses,
  now: Date.now,
})

export function verifiedTailscaleAddresses(): string[] {
  return addressCache.list()
}

export function refreshVerifiedTailscaleAddresses(): string[] {
  return addressCache.list(true)
}

/**
 * Ask the installed Tailscale client to reconnect, then wait briefly for a
 * verified local address. The client remains responsible for sign-in and VPN
 * approval; OpenPi never creates a non-Tailscale fallback.
 */
export async function ensureTailscaleReady(timeoutMs = 6_000): Promise<boolean> {
  if (refreshVerifiedTailscaleAddresses().length > 0) return true
  try {
    const child = spawn(TAILSCALE_COMMAND, ['up'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.unref()
  } catch {
    return false
  }
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    if (refreshVerifiedTailscaleAddresses().length > 0) return true
  }
  return false
}

export function isVerifiedTailscaleAddress(address: string): boolean {
  return refreshVerifiedTailscaleAddresses().includes(address)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
