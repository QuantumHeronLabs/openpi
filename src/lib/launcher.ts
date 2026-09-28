import { z } from 'zod'

export const launcherCategorySchema = z.enum(['editors', 'terminals', 'system'])
export type LauncherCategory = z.infer<typeof launcherCategorySchema>

export const launcherIconSchema = z.enum([
  'code',
  'visual-studio',
  'jetbrains',
  'android',
  'folder',
  'terminal',
  'git',
  'wsl',
  'custom',
])
export type LauncherIcon = z.infer<typeof launcherIconSchema>

export const launcherSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  label: z.string().min(1).max(80),
  category: launcherCategorySchema,
  icon: launcherIconSchema,
  available: z.boolean(),
  source: z.enum(['preset', 'custom']),
  detail: z.string().max(240).nullable(),
})
export type Launcher = z.infer<typeof launcherSchema>

export const customLauncherSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{3,80}$/),
  label: z.string().min(1).max(80),
  executable: z.string().min(1).max(1000),
  arguments: z.array(z.string().max(2000)).max(30),
})
export type CustomLauncher = z.infer<typeof customLauncherSchema>

export const customLaunchersSchema = z.array(customLauncherSchema).max(30)

export const launcherLaunchRequestSchema = z.object({ id: z.string().regex(/^[a-z0-9-]+$/) })
export const launcherCustomSaveSchema = customLauncherSchema.omit({ id: true }).extend({
  id: z
    .string()
    .regex(/^[a-z0-9-]{3,80}$/)
    .optional(),
})
export const launcherCustomRemoveSchema = z.object({ id: z.string().regex(/^[a-z0-9-]{3,80}$/) })

export interface LauncherLaunchResult {
  id: string
  command: string
  arguments: string[]
}
