import { describe, expect, it, vi } from 'vitest'
import { TailscaleAddressCache } from '../electron/mobile/tailscale'

describe('Tailscale address cache', () => {
  it('keeps status refreshes off the synchronous CLI path inside the bounded TTL', () => {
    let now = 1_000
    const load = vi.fn(() => ['100.64.0.1'])
    const cache = new TailscaleAddressCache({ load, now: () => now }, 15_000)

    expect(cache.list()).toEqual(['100.64.0.1'])
    now += 5_000
    expect(cache.list()).toEqual(['100.64.0.1'])
    expect(load).toHaveBeenCalledTimes(1)

    now += 10_000
    expect(cache.list()).toEqual(['100.64.0.1'])
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('forces a fresh address check for binding and reconnect authority', () => {
    let address = '100.64.0.1'
    const load = vi.fn(() => [address])
    const cache = new TailscaleAddressCache({ load, now: () => 1_000 })

    expect(cache.list()).toEqual(['100.64.0.1'])
    address = '100.64.0.2'
    expect(cache.list(true)).toEqual(['100.64.0.2'])
    expect(load).toHaveBeenCalledTimes(2)
  })
})
