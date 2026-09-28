import { GitReadError } from './gitErrors'
import type { MobileGitMutationPermit } from './gitMutations'
import type { MobileDevice } from './store'

/**
 * Process-local fence for Git mutation authority. A clear invalidates permits
 * before opaque change bindings or durable receipts are removed.
 */
export class MobileGitAuthority {
  private readonly generations = new Map<string, number>()

  constructor(private readonly getDevice: (deviceId: string) => MobileDevice | null) {}

  captureMutationPermit(device: MobileDevice): MobileGitMutationPermit {
    const current = this.getDevice(device.deviceId)
    if (!this.hasMutationScope(current)) throw new GitReadError('scope_denied')
    return {
      deviceId: device.deviceId,
      generation: this.generation(device.deviceId),
    }
  }

  permitAllows(permit: MobileGitMutationPermit): boolean {
    const current = this.getDevice(permit.deviceId)
    return this.hasMutationScope(current) && this.generation(permit.deviceId) === permit.generation
  }

  clearDevice(deviceId: string): void {
    this.generations.set(deviceId, this.generation(deviceId) + 1)
  }

  private hasMutationScope(device: MobileDevice | null): device is MobileDevice {
    return (
      device !== null &&
      !device.revoked &&
      device.scopes.includes('git:read') &&
      device.scopes.includes('git:stage')
    )
  }

  private generation(deviceId: string): number {
    return this.generations.get(deviceId) ?? 0
  }
}
