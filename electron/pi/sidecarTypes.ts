import type { ImageContent } from '@earendil-works/pi-ai'
import type { ImprovementControlRequest } from '../../src/lib/improvement'
import type { InsightMode } from '../../src/lib/insights'
import type { MemoryKind, RecallMatch, RunLearningSubmission } from '../../src/lib/projectLearning'
import type { ComposerIntent } from '../../src/lib/runs'
import type {
  RemoteWorkspaceDescriptor,
  WorkspaceResult,
  WorkspaceStream,
} from '../remote/workspaceProtocol'
import type { RunControlEvent } from './runExtension'

export interface PreferredModel {
  provider: string
  modelId: string
}

export interface RemoteTurnContext {
  origin: 'mobile'
  deviceId: string
  requestId: string
  threadId: string
  epoch: number
  mode: 'ask' | 'plan' | 'goal' | 'side'
  workspaceTrusted: boolean
}

export interface RemotePolicyRequest {
  requestId: string
  context: RemoteTurnContext
  toolName: string
  toolCallId: string
  operationHash: string
  reason: string
  /** Main-sidecar only. Never projected into a mobile approval payload. */
  input: unknown
}

/**
 * piSidecarTypes.ts — Shared types for the Pi SDK sidecar process.
 *
 * These types define the IPC protocol between the Electron main process
 * (piSidecarHost.ts) and the sidecar child process (piSidecar.ts).
 *
 * Extracted from piSidecar.ts because they are imported by many modules
 * and keep the runtime sidecar module focused on implementation.
 */

export type SidecarCommand =
  | {
      type: 'start_session'
      cwd: string
      sessionFile?: string
      forkEntryId?: string
      requestId?: string
      workspaceTrusted?: boolean
      remoteWorkspace?: RemoteWorkspaceDescriptor
      environment?: Record<string, string>
      preferredModel?: PreferredModel
      improvementControl?: boolean
    }
  | {
      type: 'prompt'
      text: string
      contextPrefix?: string
      images?: ImageContent[]
      intent?: ComposerIntent
      runContext?: { id: string; epoch: number; contractVersion: number; continuationId?: string }
      origin?: RemoteTurnContext
    }
  | { type: 'set_insight_mode'; mode: InsightMode }
  | { type: 'set_project_memory'; enabled: boolean }
  | { type: 'set_learning_context'; context: LearningContext | null }
  | { type: 'set_improvement_control'; enabled: boolean }
  | { type: 'remote_policy_response'; requestId: string; approved: boolean }
  | { type: 'project_memory_result'; requestId: string; matches: RecallMatch[]; error?: string }
  | { type: 'run_learning_result'; requestId: string; error?: string }
  | { type: 'improvement_result'; requestId: string; text: string; error?: string }
  | {
      type: 'steer'
      text: string
      contextPrefix?: string
      images?: ImageContent[]
      origin?: RemoteTurnContext
    }
  | {
      type: 'follow_up'
      text: string
      contextPrefix?: string
      images?: ImageContent[]
      origin?: RemoteTurnContext
    }
  | { type: 'list_prompt_templates'; requestId: string; cwd?: string; workspaceTrusted?: boolean }
  | { type: 'list_slash_commands'; requestId: string; cwd?: string; workspaceTrusted?: boolean }
  | { type: 'list_skills'; requestId: string; cwd?: string; workspaceTrusted?: boolean }
  | {
      type: 'read_skill_file'
      requestId: string
      path: string
      cwd?: string
      workspaceTrusted?: boolean
    }
  | { type: 'abort' }
  | { type: 'set_model'; provider: string; modelId: string; requestId?: string }
  | { type: 'set_thinking'; level: string }
  | { type: 'get_stats'; requestId: string }
  | { type: 'get_models'; requestId: string }
  | { type: 'execute_bash'; requestId: string; command: string; excludeFromContext?: boolean }
  | { type: 'set_session_name'; name: string }
  | { type: 'fork_session'; entryId: string; requestId?: string }
  | { type: 'compact'; customInstructions?: string; requestId: string }
  | { type: 'reload_session'; requestId: string }
  | { type: 'get_session_info'; requestId: string }
  | { type: 'copy_last_assistant_text'; requestId: string }
  | { type: 'get_settings'; requestId: string }
  | { type: 'save_settings'; scope: 'global' | 'project'; settings: Record<string, unknown> }
  | { type: 'get_default_project_trust'; requestId: string }
  | { type: 'set_default_project_trust'; defaultProjectTrust: 'ask' | 'always' | 'never' }
  | { type: 'get_providers'; requestId: string }
  | { type: 'set_provider_key'; provider: string; apiKey: string }
  | { type: 'remove_provider_key'; provider: string }
  | { type: 'invalidate_models' }
  | { type: 'login_provider'; requestId: string; providerId: string }
  | { type: 'logout_provider'; providerId: string }
  | { type: 'resolve_provider_prompt'; providerId: string; value: string }
  | {
      type: 'extension_ui_response'
      id: string
      cancelled?: boolean
      confirmed?: boolean
      value?: string
    }
  | { type: 'stop' }
  | WorkspaceResult
  | WorkspaceStream

export type SidecarMessage =
  | { type: 'ready' }
  // `epoch` is stamped by the sidecar's send() on session traffic. It counts
  // session replacements, so main can discard events emitted by a session the
  // user has already switched away from — without it, a late event from the
  // outgoing thread lands in the incoming one.
  | { type: 'session_ready'; requestId?: string; payload: SessionReadyPayload; epoch?: number }
  | { type: 'session_event'; event: Record<string, unknown>; epoch?: number }
  | { type: 'session_error'; requestId?: string; message: string; code?: string }
  | { type: 'session_index_updated' }
  | { type: 'stats_result'; requestId: string; stats: Record<string, unknown> }
  | { type: 'models_result'; requestId: string; models: unknown[] }
  | {
      type: 'model_set_result'
      requestId: string
      ok: boolean
      message?: string
      model?: SessionReadyPayload['model']
    }
  | { type: 'bash_result'; requestId: string; result: unknown }
  | { type: 'session_info_result'; requestId: string; info: SessionInfoPayload }
  | { type: 'last_assistant_text_result'; requestId: string; text: string | null }
  | { type: 'settings_result'; requestId: string; result: unknown }
  | { type: 'providers_result'; requestId: string; providers: unknown[] }
  | {
      type: 'default_project_trust_result'
      requestId: string
      defaultProjectTrust: 'ask' | 'always' | 'never'
    }
  | { type: 'prompt_templates_result'; requestId: string; prompts: unknown[] }
  | { type: 'slash_commands_result'; requestId: string; commands: unknown[] }
  | { type: 'skills_result'; requestId: string; skills: unknown[] }
  | { type: 'skill_file_result'; requestId: string; content: string | null }
  | { type: 'provider_login_event'; requestId: string; event: unknown }
  | { type: 'output_append'; line: { level: string; text: string; ts: number } }
  | {
      type: 'run_control'
      event: RunControlEvent
    }
  | {
      type: 'project_memory_query'
      requestId: string
      query: string
      kinds: MemoryKind[]
      limit: number
    }
  | { type: 'run_learning_submission'; requestId: string; submission: RunLearningSubmission }
  | { type: 'improvement_request'; requestId: string; request: ImprovementControlRequest }
  | {
      type: 'extension_ui_request'
      request: import('../../src/lib/extensionUiTypes').ExtensionUiRequest
    }
  | { type: 'remote_policy_request'; request: RemotePolicyRequest }
  | { type: 'error'; requestId?: string; message: string }
  | { type: 'stopped' }
  | import('../remote/workspaceProtocol').WorkspaceRequest

/**
 * How the open session relates to the file the user actually asked for
 * (ADR-003). 'read-write' is the normal case. 'cloned' means the requested
 * file was unsafe to write — newer session format, unreadable header, or
 * another process holding the advisory lock — so a detached copy was opened
 * instead and edits will NOT flow back to `requestedSessionFile`.
 */
export type SessionAccessInfo = {
  mode: 'read-write' | 'cloned' | 'blocked'
  /** The file the user asked for. Null for brand-new sessions. */
  requestedSessionFile: string | null
  reasons: string[]
  /** Ready-to-display explanations. */
  messages: string[]
}

export type SessionReadyPayload = {
  cwd: string
  sessionFile: string | null
  access: SessionAccessInfo
  sessionId: string | null
  sessionName: string | null
  model: {
    id: string
    name: string
    provider: string
    reasoning: boolean
    contextWindow: number
  } | null
  thinkingLevel: string | null
}

export interface LearningContext {
  runId: string
  contractVersion: number
  evidenceUris: string[]
  summary: string
  checks: Array<{ label: string; result: 'passed' }>
  files: string[]
}

export type SessionInfoPayload = {
  sessionFile: string | null
  sessionId: string | null
  sessionName: string | null
  model: {
    id: string
    name: string
    provider: string
    reasoning: boolean
    contextWindow: number
  } | null
  thinkingLevel: string | null
  messageCount: number
  contextUsagePercent: number | null
  contextTokens: number | null
  contextWindow: number | null
}
