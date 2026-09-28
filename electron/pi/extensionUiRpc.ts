import { type ExtensionUIContext, Theme, type ThemeColor } from '@earendil-works/pi-coding-agent'
import type { ExtensionUiRequest, ExtensionUiResponse } from '../../src/lib/extensionUiTypes'
import type { ExtensionUiBridgeSinks } from './extensionUiBridge'
import { emitExtensionNotify, extensionNotifyLevelFromPi } from './extensionUiBridge'
import { fulfillExtensionUiPending, registerExtensionUiPending } from './extensionUiPending'

const DEFAULT_DIALOG_TIMEOUT_MS = 120_000

type ThemeBackground = Parameters<Theme['bg']>[0]

const HEADLESS_FOREGROUND: Record<ThemeColor, string> = {
  accent: '#ffffff',
  border: '#ffffff',
  borderAccent: '#ffffff',
  borderMuted: '#ffffff',
  success: '#ffffff',
  error: '#ffffff',
  warning: '#ffffff',
  muted: '#ffffff',
  dim: '#ffffff',
  text: '#ffffff',
  thinkingText: '#ffffff',
  userMessageText: '#ffffff',
  customMessageText: '#ffffff',
  customMessageLabel: '#ffffff',
  toolTitle: '#ffffff',
  toolOutput: '#ffffff',
  mdHeading: '#ffffff',
  mdLink: '#ffffff',
  mdLinkUrl: '#ffffff',
  mdCode: '#ffffff',
  mdCodeBlock: '#ffffff',
  mdCodeBlockBorder: '#ffffff',
  mdQuote: '#ffffff',
  mdQuoteBorder: '#ffffff',
  mdHr: '#ffffff',
  mdListBullet: '#ffffff',
  toolDiffAdded: '#ffffff',
  toolDiffRemoved: '#ffffff',
  toolDiffContext: '#ffffff',
  syntaxComment: '#ffffff',
  syntaxKeyword: '#ffffff',
  syntaxFunction: '#ffffff',
  syntaxVariable: '#ffffff',
  syntaxString: '#ffffff',
  syntaxNumber: '#ffffff',
  syntaxType: '#ffffff',
  syntaxOperator: '#ffffff',
  syntaxPunctuation: '#ffffff',
  thinkingOff: '#ffffff',
  thinkingMinimal: '#ffffff',
  thinkingLow: '#ffffff',
  thinkingMedium: '#ffffff',
  thinkingHigh: '#ffffff',
  thinkingXhigh: '#ffffff',
  thinkingMax: '#ffffff',
  bashMode: '#ffffff',
}

const HEADLESS_BACKGROUND: Record<ThemeBackground, string> = {
  selectedBg: '#000000',
  userMessageBg: '#000000',
  customMessageBg: '#000000',
  toolPendingBg: '#000000',
  toolSuccessBg: '#000000',
  toolErrorBg: '#000000',
}

class HeadlessTheme extends Theme {
  constructor() {
    super(HEADLESS_FOREGROUND, HEADLESS_BACKGROUND, 'truecolor', { name: 'openpi-headless' })
  }

  override fg(_color: ThemeColor, text: string): string {
    return text
  }

  override bg(_color: ThemeBackground, text: string): string {
    return text
  }

  override bold(text: string): string {
    return text
  }

  override italic(text: string): string {
    return text
  }

  override underline(text: string): string {
    return text
  }

  override inverse(text: string): string {
    return text
  }

  override strikethrough(text: string): string {
    return text
  }
}

const HEADLESS_THEME = new HeadlessTheme()

function dialogPromise<T>(
  sinks: ExtensionUiBridgeSinks,
  buildRequest: (id: string) => ExtensionUiRequest,
  parse: (response: ExtensionUiResponse) => T,
  defaultValue: T,
  opts?: { signal?: AbortSignal; timeout?: number }
): Promise<T> {
  if (opts?.signal?.aborted) return Promise.resolve(defaultValue)

  const id = crypto.randomUUID()
  const timeoutMs = opts?.timeout ?? DEFAULT_DIALOG_TIMEOUT_MS

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      opts?.signal?.removeEventListener('abort', onAbort)
      fulfillExtensionUiPending({ id, cancelled: true })
      resolve(defaultValue)
    }
    opts?.signal?.addEventListener('abort', onAbort, { once: true })

    registerExtensionUiPending(
      id,
      timeoutMs,
      (response) => {
        opts?.signal?.removeEventListener('abort', onAbort)
        resolve(parse(response))
      },
      (err) => {
        opts?.signal?.removeEventListener('abort', onAbort)
        reject(err)
      }
    )

    sinks.postExtensionUiRequest(buildRequest(id))
  })
}

/** Pi RPC-mode parity for ctx.ui dialog methods (confirm/select/input/editor). */
export function createOpenPiExtensionUIContext(sinks: ExtensionUiBridgeSinks): ExtensionUIContext {
  return {
    select: (title, options, opts) =>
      dialogPromise(
        sinks,
        (id) => ({ id, method: 'select', title, options, timeout: opts?.timeout }),
        (r) => (r.cancelled ? undefined : r.value),
        undefined,
        opts
      ),
    confirm: (title, message, opts) =>
      dialogPromise(
        sinks,
        (id) => ({ id, method: 'confirm', title, message, timeout: opts?.timeout }),
        (r) => (r.cancelled ? false : (r.confirmed ?? false)),
        false,
        opts
      ),
    input: (title, placeholder, opts) =>
      dialogPromise(
        sinks,
        (id) => ({ id, method: 'input', title, placeholder, timeout: opts?.timeout }),
        (r) => (r.cancelled ? undefined : r.value),
        undefined,
        opts
      ),
    editor: (title, prefill) =>
      dialogPromise(
        sinks,
        (id) => ({ id, method: 'editor', title, prefill }),
        (r) => (r.cancelled ? undefined : r.value),
        undefined
      ),
    notify(message, type) {
      emitExtensionNotify(sinks, extensionNotifyLevelFromPi(type), message)
    },
    onTerminalInput: () => () => {},
    setStatus: () => {},
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    setWidget: () => {},
    setFooter: () => {},
    setHeader: () => {},
    setTitle: () => {},
    custom: (async () => undefined) as ExtensionUIContext['custom'],
    pasteToEditor: () => {},
    setEditorText: () => {},
    getEditorText: () => '',
    addAutocompleteProvider: () => {},
    setEditorComponent: () => {},
    getEditorComponent: () => undefined,
    get theme() {
      return HEADLESS_THEME
    },
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false, error: 'Theme switching not supported in OpenPi' }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {},
  }
}
