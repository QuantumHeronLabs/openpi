import { projectIdForPath } from '../../src/lib/companion'
import type { RunState } from '../../src/lib/runs'

export interface ProjectScope {
  projectId: string
  projectPath: string
}

/** Main-owned identity boundary. Managed worktrees always learn against their repository root. */
export class ProjectScopeResolver {
  resolveWorkspace(workspacePath: string): ProjectScope {
    return this.fromPath(workspacePath)
  }

  resolveRun(run: RunState): ProjectScope {
    return this.fromPath(run.managedTask?.repositoryRoot ?? run.workspacePath)
  }

  private fromPath(projectPath: string): ProjectScope {
    return { projectId: projectIdForPath(projectPath), projectPath }
  }
}
