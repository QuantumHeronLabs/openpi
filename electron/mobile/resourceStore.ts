import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { MobileWorkspaceResourceKind } from '../../src/lib/mobile/workspace'

export type MobileWorkspaceOrigin = 'local' | 'ssh_workspace' | 'persistent_runner'

export interface MobileWorkspaceResourceRecord {
  resourceId: string
  projectId: string
  origin: MobileWorkspaceOrigin
  targetPath: string
  displayPath: string
  kind: MobileWorkspaceResourceKind
  size: number | null
  revision: string | null
}

export interface MobileWorkspaceResourceInput {
  projectId: string
  origin: MobileWorkspaceOrigin
  targetPath: string
  displayPath: string
  kind: MobileWorkspaceResourceKind
  size?: number
  revision?: string
}

export interface MobileWorkspaceResourceRegistry {
  remember(input: MobileWorkspaceResourceInput): MobileWorkspaceResourceRecord
  get(projectId: string, resourceId: string): MobileWorkspaceResourceRecord | null
  markSafeRead(deviceId: string, resource: MobileWorkspaceResourceRecord): void
  getOwned(
    deviceId: string,
    projectId: string,
    resourceId: string
  ): MobileWorkspaceResourceRecord | null
  clearDevice(deviceId: string): void
}

interface ResourceRow {
  resource_id: string
  project_id: string
  origin: MobileWorkspaceOrigin
  target_path: string
  display_path: string
  kind: MobileWorkspaceResourceKind
  size: number | null
  revision: string | null
}

/** Main-only durable mappings. Neither target paths nor origins cross the wire. */
export class MobileResourceStore implements MobileWorkspaceResourceRegistry {
  constructor(private readonly db: Database.Database) {}

  remember(input: MobileWorkspaceResourceInput): MobileWorkspaceResourceRecord {
    const now = Date.now()
    const existing = this.db
      .prepare(
        `select resource_id, project_id, origin, target_path, display_path, kind, size, revision
         from mobile_workspace_resources where project_id = ? and target_path = ?`
      )
      .get(input.projectId, input.targetPath) as ResourceRow | undefined
    const resourceId = existing?.resource_id ?? randomUUID()
    this.db
      .prepare(
        `insert into mobile_workspace_resources(
          resource_id, project_id, origin, target_path, display_path, kind, size, revision, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(project_id, target_path) do update set
          origin=excluded.origin, display_path=excluded.display_path, kind=excluded.kind,
          size=excluded.size, revision=excluded.revision, updated_at=excluded.updated_at`
      )
      .run(
        resourceId,
        input.projectId,
        input.origin,
        input.targetPath,
        input.displayPath,
        input.kind,
        input.size ?? null,
        input.revision ?? null,
        now
      )
    this.trimProject(input.projectId)
    return {
      resourceId,
      projectId: input.projectId,
      origin: input.origin,
      targetPath: input.targetPath,
      displayPath: input.displayPath,
      kind: input.kind,
      size: input.size ?? null,
      revision: input.revision ?? null,
    }
  }

  get(projectId: string, resourceId: string): MobileWorkspaceResourceRecord | null {
    const row = this.db
      .prepare(
        `select resource_id, project_id, origin, target_path, display_path, kind, size, revision
         from mobile_workspace_resources where project_id = ? and resource_id = ?`
      )
      .get(projectId, resourceId) as ResourceRow | undefined
    return row
      ? {
          resourceId: row.resource_id,
          projectId: row.project_id,
          origin: row.origin,
          targetPath: row.target_path,
          displayPath: row.display_path,
          kind: row.kind,
          size: row.size,
          revision: row.revision,
        }
      : null
  }

  markSafeRead(deviceId: string, resource: MobileWorkspaceResourceRecord): void {
    if (!resource.revision) return
    this.db
      .prepare(
        `insert into mobile_workspace_resource_reads(device_id, project_id, resource_id, revision, read_at)
         values (?, ?, ?, ?, ?)
         on conflict(device_id, resource_id) do update set project_id=excluded.project_id,
         revision=excluded.revision, read_at=excluded.read_at`
      )
      .run(deviceId, resource.projectId, resource.resourceId, resource.revision, Date.now())
  }

  getOwned(
    deviceId: string,
    projectId: string,
    resourceId: string
  ): MobileWorkspaceResourceRecord | null {
    const row = this.db
      .prepare(
        `select resource_id, project_id, origin, target_path, display_path, kind, size, revision
         from mobile_workspace_resources where project_id=? and resource_id=? and exists (
           select 1 from mobile_workspace_resource_reads
           where device_id=? and project_id=? and resource_id=? and revision=mobile_workspace_resources.revision
         )`
      )
      .get(projectId, resourceId, deviceId, projectId, resourceId) as ResourceRow | undefined
    return row
      ? {
          resourceId: row.resource_id,
          projectId: row.project_id,
          origin: row.origin,
          targetPath: row.target_path,
          displayPath: row.display_path,
          kind: row.kind,
          size: row.size,
          revision: row.revision,
        }
      : null
  }

  clearDevice(deviceId: string): void {
    this.db.prepare('delete from mobile_workspace_resource_reads where device_id = ?').run(deviceId)
  }

  private trimProject(projectId: string): void {
    this.db
      .prepare(
        `delete from mobile_workspace_resources where resource_id in (
          select resource_id from mobile_workspace_resources
          where project_id = ? and not exists (
            select 1 from mobile_workspace_saves
            where mobile_workspace_saves.resource_id = mobile_workspace_resources.resource_id
              and mobile_workspace_saves.expires_at > ?
          ) order by updated_at desc limit -1 offset 5000
        )`
      )
      .run(projectId, Date.now())
  }
}
