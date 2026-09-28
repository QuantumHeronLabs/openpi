import { isUtf8 } from 'node:buffer'
import { GitReadError } from './gitErrors'
import { readMobileGitSource } from './gitSource'
import type { WorkspaceRoot } from './workspaceIdentity'
import { containsMobileSecret } from './workspaceSafety'

/** Produces a bounded-safe untracked-file diff without asking Git to reveal a local path. */
export async function untrackedGitDiff(root: WorkspaceRoot, displayPath: string): Promise<string> {
  const source = await readMobileGitSource(root, displayPath)
  if (!isUtf8(source) || source.includes(0)) throw new GitReadError('binary_file')
  if (containsMobileSecret(source)) throw new GitReadError('resource_forbidden')
  const lines = source
    .toString('utf8')
    .split('\n')
    .map((line) => `+${line}`)
  return [
    `diff --git a/${displayPath} b/${displayPath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${displayPath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines,
  ].join('\n')
}

/** Rejects data Git identified as binary or containing a credential before mobile projection. */
export function assertSafeGitDiff(diff: string): void {
  const bytes = Buffer.from(diff, 'utf8')
  if (diff.includes('Binary files ') || !isUtf8(bytes) || bytes.includes(0))
    throw new GitReadError('binary_file')
  if (containsMobileSecret(bytes)) throw new GitReadError('resource_forbidden')
}
