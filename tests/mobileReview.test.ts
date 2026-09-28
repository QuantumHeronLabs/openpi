import { describe, expect, it } from 'vitest'
import {
  projectMobileReviewDiff,
  projectMobileReviewSummary,
  reviewDiffHash,
} from '../electron/mobile/review'

describe('mobile review projection', () => {
  it('exposes bounded counts and safe relative labels only', () => {
    const summary = projectMobileReviewSummary({
      changes: [
        {
          id: 'change-1',
          path: 'src\\mobile\\Gateway.ts',
          toolCallId: 'tool-1',
          toolName: 'edit',
          status: 'modified',
          createdAt: 1,
          diff: 'secret diff',
          beforeContent: 'before',
          afterContent: 'after',
          totalAdded: 8,
          totalRemoved: 3,
          truncated: false,
        },
        {
          id: 'change-2',
          path: 'C:\\Users\\secret\\file.ts',
          toolCallId: 'tool-2',
          toolName: 'write',
          status: 'created',
          createdAt: 2,
          diff: 'secret diff',
          beforeContent: null,
          afterContent: 'after',
          totalAdded: 2,
          totalRemoved: 0,
          truncated: false,
        },
        {
          id: 'change-3',
          path: 'README.md',
          toolCallId: 'tool-3',
          toolName: 'write',
          status: 'created',
          createdAt: 3,
          diff: '',
          beforeContent: null,
          afterContent: 'line one\nline two\n',
          totalAdded: 0,
          totalRemoved: 0,
          truncated: false,
        },
      ],
    })
    expect(summary).toMatchObject({ files: 3, addedLines: 12, removedLines: 3 })
    expect(summary?.items).toHaveLength(3)
    expect(summary?.items[0]).toMatchObject({
      path: 'src/mobile/Gateway.ts',
      status: 'modified',
      addedLines: 8,
      removedLines: 3,
    })
    expect(summary?.items[0]?.ref).toMatch(/^[a-f0-9]{32}$/u)
    expect(summary?.items[1]).toMatchObject({ path: '[path]', status: 'created' })
    expect(summary?.items[2]).toMatchObject({ path: 'README.md', status: 'created' })
    expect(JSON.stringify(summary)).not.toContain('secret')
  })

  it('projects one bounded diff by opaque reference and removes path leakage', () => {
    const source = {
      changes: [
        {
          id: 'change-1',
          path: 'src\\Gateway.ts',
          toolCallId: 'tool-1',
          toolName: 'edit',
          status: 'modified' as const,
          createdAt: 1,
          diff: '+++ C:\\Users\\secret\\file.ts\n+token=secret-value',
          beforeContent: 'before',
          afterContent: 'after',
          totalAdded: 1,
          totalRemoved: 0,
          truncated: false,
        },
      ],
    }
    const summary = projectMobileReviewSummary(source)
    const ref = summary?.items[0]?.ref
    expect(ref).toBeDefined()
    const diff = projectMobileReviewDiff(source, ref ?? '')
    expect(diff).toMatchObject({ path: 'src/Gateway.ts', truncated: false })
    expect(diff?.diff).toContain('[path]')
    expect(diff?.diff).not.toContain('secret-value')
    expect(diff?.diffHash).toBe(reviewDiffHash('src\\Gateway.ts', source.changes[0].diff))
    expect(projectMobileReviewDiff(source, '0'.repeat(32))).toBeUndefined()
  })
})
