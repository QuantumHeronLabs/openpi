import { z } from 'zod'

export const MOBILE_WORKSPACE_MAX_FILE_BYTES = 1024 * 1024
export const MOBILE_WORKSPACE_MAX_READ_BYTES = 32 * 1024
export const MOBILE_WORKSPACE_TREE_PAGE_SIZE = 100
export const MOBILE_WORKSPACE_SEARCH_PAGE_SIZE = 25

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => (character.codePointAt(0) ?? 0) < 32)
}

export const mobileWorkspaceResourceKindSchema = z.enum(['file', 'directory'])
export type MobileWorkspaceResourceKind = z.infer<typeof mobileWorkspaceResourceKindSchema>

export const mobileWorkspaceResourceCapabilitySchema = z.enum(['tree', 'read'])
export type MobileWorkspaceResourceCapability = z.infer<
  typeof mobileWorkspaceResourceCapabilitySchema
>

export const mobileWorkspaceCapabilitySchema = z.enum(['tree', 'search', 'file.read', 'file.save'])
export type MobileWorkspaceCapability = z.infer<typeof mobileWorkspaceCapabilitySchema>

export const mobileWorkspaceDisplayPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .superRefine((value, context) => {
    if (value.startsWith('/') || value.includes('\\') || /^[A-Za-z]:/u.test(value)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Path must be project-relative.' })
      return
    }
    const segments = value.split('/')
    if (
      segments.some(
        (segment) => !segment || segment === '.' || segment === '..' || hasControlCharacter(segment)
      )
    )
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Path is not safe for display.' })
  })

export const mobileWorkspaceResourceSchema = z.object({
  resourceId: z.string().uuid(),
  displayPath: mobileWorkspaceDisplayPathSchema,
  kind: mobileWorkspaceResourceKindSchema,
  size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  revision: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  capabilities: z.array(mobileWorkspaceResourceCapabilitySchema).max(2),
})
export type MobileWorkspaceResource = z.infer<typeof mobileWorkspaceResourceSchema>

export const mobileWorkspaceCursorSchema = z.string().uuid()

export const mobileWorkspaceTreePageSchema = z.object({
  items: z.array(mobileWorkspaceResourceSchema).max(MOBILE_WORKSPACE_TREE_PAGE_SIZE),
  nextCursor: mobileWorkspaceCursorSchema.nullable(),
})
export type MobileWorkspaceTreePage = z.infer<typeof mobileWorkspaceTreePageSchema>

export const mobileWorkspaceSearchResultSchema = z.object({
  resource: mobileWorkspaceResourceSchema,
  snippet: z.string().min(1).max(512),
})
export type MobileWorkspaceSearchResult = z.infer<typeof mobileWorkspaceSearchResultSchema>

export const mobileWorkspaceSearchPageSchema = z.object({
  items: z.array(mobileWorkspaceSearchResultSchema).max(MOBILE_WORKSPACE_SEARCH_PAGE_SIZE),
  nextCursor: mobileWorkspaceCursorSchema.nullable(),
  truncated: z.boolean(),
})
export type MobileWorkspaceSearchPage = z.infer<typeof mobileWorkspaceSearchPageSchema>

export const mobileWorkspaceFileReadSchema = z
  .object({
    resourceId: z.string().uuid(),
    displayPath: mobileWorkspaceDisplayPathSchema,
    content: z.string().max(MOBILE_WORKSPACE_MAX_READ_BYTES),
    offset: z.number().int().nonnegative().max(MOBILE_WORKSPACE_MAX_FILE_BYTES),
    nextOffset: z.number().int().nonnegative().max(MOBILE_WORKSPACE_MAX_FILE_BYTES).nullable(),
    size: z.number().int().nonnegative().max(MOBILE_WORKSPACE_MAX_FILE_BYTES),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    eof: z.boolean(),
  })
  .superRefine((value, context) => {
    if (value.offset > value.size)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['offset'],
        message: 'Offset exceeds size.',
      })
    if (
      value.nextOffset !== null &&
      (value.nextOffset <= value.offset || value.nextOffset > value.size)
    )
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['nextOffset'],
        message: 'Next offset is invalid.',
      })
    if (value.eof !== (value.nextOffset === null))
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['eof'], message: 'EOF is invalid.' })
  })
export type MobileWorkspaceFileRead = z.infer<typeof mobileWorkspaceFileReadSchema>

const mobileWorkspaceQuerySchema = z
  .string()
  .min(1)
  .max(256)
  .superRefine((value, context) => {
    if (!value.trim() || value.includes('\0'))
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Search query is invalid.' })
  })

export const mobileWorkspaceRequestPayloadSchemas = [
  z
    .object({
      op: z.literal('workspace.tree'),
      projectId: z.string().uuid(),
      directoryId: z.string().uuid().optional(),
      cursor: mobileWorkspaceCursorSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('workspace.search'),
      projectId: z.string().uuid(),
      query: mobileWorkspaceQuerySchema,
      cursor: mobileWorkspaceCursorSchema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('workspace.file.read'),
      projectId: z.string().uuid(),
      resourceId: z.string().uuid(),
      offset: z.number().int().nonnegative().max(MOBILE_WORKSPACE_MAX_FILE_BYTES).optional(),
      expectedRevision: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    })
    .strict(),
] as const
