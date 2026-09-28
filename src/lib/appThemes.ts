export const FIRST_PARTY_THEME_IDS = ['openpi-signal-dark', 'openpi-signal-light'] as const
export type FirstPartyThemeId = (typeof FIRST_PARTY_THEME_IDS)[number]

const LEGACY_THEME_MAP: Record<string, FirstPartyThemeId> = {
  'heron-flight': 'openpi-signal-dark',
  'natural-focus': 'openpi-signal-light',
}

export interface ThemeVisualProfile {
  id: FirstPartyThemeId
  displayName: string
  colorScheme: 'dark' | 'light'
  motif: 'signal-lattice'
  motion: 'precise' | 'ambient'
}

export const THEME_VISUAL_PROFILES: Record<FirstPartyThemeId, ThemeVisualProfile> = {
  'openpi-signal-dark': {
    id: 'openpi-signal-dark',
    displayName: 'OpenPi Signal Dark',
    colorScheme: 'dark',
    motif: 'signal-lattice',
    motion: 'precise',
  },
  'openpi-signal-light': {
    id: 'openpi-signal-light',
    displayName: 'OpenPi Signal Light',
    colorScheme: 'light',
    motif: 'signal-lattice',
    motion: 'ambient',
  },
}

export function migrateLegacyThemeId(value: string): string {
  return LEGACY_THEME_MAP[value] ?? value
}

export function firstPartyColorScheme(id: FirstPartyThemeId): 'dark' | 'light' {
  return THEME_VISUAL_PROFILES[id].colorScheme
}

export function isFirstPartyThemeId(value: string | null | undefined): value is FirstPartyThemeId {
  return Boolean(value && FIRST_PARTY_THEME_IDS.includes(value as FirstPartyThemeId))
}
