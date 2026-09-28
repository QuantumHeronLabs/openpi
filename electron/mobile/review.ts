import { createHash } from 'node:crypto'
import type { AgentReviewSummary } from '../../src/lib/ipc'
import {
  type MobileReviewDiff,
  type MobileReviewSummary,
  truncateMobileText,
} from '../../src/lib/mobile'
import { redact } from '../services/secretRedact'

const MAX_REVIEW_ITEMS = 30

export function projectMobileReviewSummary(
  summary: AgentReviewSummary
): MobileReviewSummary | undefined {
  if (summary.changes.length === 0) return undefined
  return {
    files: summary.changes.length,
    addedLines: summary.changes.reduce((total, change) => total + lineCounts(change).added, 0),
    removedLines: summary.changes.reduce((total, change) => total + lineCounts(change).removed, 0),
    items: summary.changes.slice(0, MAX_REVIEW_ITEMS).map((change) => {
      const counts = lineCounts(change)
      return {
        ref: reviewRef(change.id),
        path: safeReviewPath(change.path),
        status: change.status,
        addedLines: counts.added,
        removedLines: counts.removed,
      }
    }),
  }
}

export function projectMobileReviewDiff(
  summary: AgentReviewSummary,
  ref: string
): MobileReviewDiff | undefined {
  const change = summary.changes.find((item) => reviewRef(item.id) === ref)
  if (!change) return undefined
  const bounded = truncateMobileText(sanitizeReviewText(change.diff), 48 * 1024)
  return {
    ref,
    path: safeReviewPath(change.path),
    diff: bounded.text,
    truncated: bounded.truncated || change.truncated,
    diffHash: reviewDiffHash(change.path, change.diff),
  }
}

export function reviewDiffHash(path: string, diff: string): string {
  return createHash('sha256')
    .update(path, 'utf8')
    .update('\0', 'utf8')
    .update(diff, 'utf8')
    .digest('hex')
}

function reviewRef(id: string): string {
  return createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 32)
}

function sanitizeReviewText(value: string): string {
  return redact(value)
    .replace(/[A-Za-z]:[\\/][^\s\r\n]*/gu, '[path]')
    .replace(/(?:^|\s)(\/[^\s\r\n]+)/gu, (match) => match.replace(/\/[^\s\r\n]+/u, '[path]'))
}

function lineCounts(change: AgentReviewSummary['changes'][number]): {
  added: number
  removed: number
} {
  if (change.totalAdded > 0 || change.totalRemoved > 0)
    return { added: change.totalAdded, removed: change.totalRemoved }
  if (change.status === 'created') return { added: contentLines(change.afterContent), removed: 0 }
  if (change.status === 'deleted') return { added: 0, removed: contentLines(change.beforeContent) }
  return { added: 0, removed: 0 }
}

function contentLines(value: string | null): number {
  if (!value) return 0
  const lines = value.split(/\r?\n/u)
  return lines.at(-1) === '' ? lines.length - 1 : lines.length
}

function safeReviewPath(value: string): string {
  const normalized = value.replace(/\\/g, '/').trim()
  if (/^[A-Za-z]:\//u.test(normalized) || normalized.startsWith('/') || normalized.startsWith('//'))
    return '[path]'
  const segments = normalized.split('/').filter((segment) => segment.length > 0 && segment !== '.')
  if (segments.some((segment) => segment === '..')) return '[path]'
  return truncateMobileText(segments.join('/') || '[file]', 256).text
}
