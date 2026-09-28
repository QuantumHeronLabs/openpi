# Decision: First-class mobile editor with main-owned execution

Status: accepted
Date: 2026-08-09

## Context

The Android companion already provides an authenticated, scoped, sanitized view of
Desktop projects and chats. The product now needs a first-class mobile editor and
Git-review experience for local, SSH Workspace, and Persistent Runner projects.

That must not turn the Android app into a remote shell, a filesystem/Git authority,
or a second Pi runtime. It must also preserve the Desktop user's foreground
workspace, thread, review, and Git-panel selection while a mobile device works on
an explicit target.

## Decision

Android is a first-class **editor and Git-review UI** through a versioned,
capability-gated Desktop gateway. Electron main is the sole filesystem and Git
executor for all origins. The Android app sends typed, explicit intent and renders
only Desktop-projected, bounded data.

The initial optional scopes are:

- `workspace:read`
- `workspace:write`
- `git:read`
- `git:stage`
- `git:commit`
- `approvals:v2`

Baseline clients and existing pairings retain their current scopes. Desktop never
adds optional scope strings silently. A scope upgrade is a named, expiring offer
with a nonce; Android displays the exact additions and signs Desktop-issued
canonical data with its Keystore key. Desktop verifies it, updates stored scopes
transactionally, then re-authenticates the connection before projecting the new
capabilities. Forget, revocation, host removal, and editor-scope removal clear
source drafts and editor memory for that host.

## Boundary

All workspace and Git operations use explicit opaque targets:

```text
ProjectTarget  = hostId + projectId
ResourceTarget = ProjectTarget + resourceId
ChangeTarget   = ProjectTarget + changeId
```

An opaque ID selects a server-side mapping; it does not grant authority. Main
resolves the mapping and revalidates scope, project availability, containment,
stale coordinates, and the requested operation immediately before execution.

Permitted mobile projection is limited to normalized project-relative display paths,
bounded UTF-8 source/diff text, safe metadata, opaque identities, capabilities, and
typed failures. It must never include:

- Desktop absolute paths, raw remote roots, Pi/session IDs, or JSONL locations;
- credentials, tokens, shell/terminal commands, tool arguments, or raw tool output;
- an Android-direct filesystem, Git, process, terminal, or generic command API.

Read operations are paged and bounded: directory pages contain at most 100 entries,
search pages at most 25 bounded snippets, source files at most 1 MiB, and transfer
chunks at most 32 KiB. Binary, oversized, protected, traversal, symlink/junction
escape, unavailable-origin, and stale cases have typed failures with no path leak.

## Files and saves

Desktop persists random resource mappings and resolves them against an explicit
project adapter. Local adapters use canonical realpath containment. SSH Workspace
and Persistent Runner adapters use their authenticated Desktop-owned transports;
unfinished adapters are capability-hidden rather than emulated through a local
fallback.

Save is a bounded begin/chunk/commit protocol. Its precondition binds the resource,
project, device, request ID, base hash, final SHA-256, and byte count. Main checks
the current base hash and protected-path policy, performs atomic replacement, and
returns a durable receipt. A changed source returns `stale_file`; Android preserves
the draft and never retries the write automatically.

Routine Save is an explicit mobile user intent. Once `workspace:write` is granted,
it does not require a redundant second confirmation. Protected or agent-originated
operations can still require an approval-v2 decision.

## Git

Git reads project status and bounded diffs through opaque change IDs plus a status
revision. Stage and unstage accept exact IDs only and revalidate that revision. They
must not force-add ignored files or stage all files.

Commit rechecks an exact reviewed staged-set digest while holding the main-owned Git
lock. Any undisclosed, newly staged, changed, hidden, or unrelated pre-staged file
causes `stale_git`. Mobile does not gain push, amend, signoff, checkout, revert,
discard, merge, terminal, or shell authority.

Routine Stage is an explicit mobile intent and needs no duplicate confirmation after
scope grant. Commit gets one confirmation that names the project, branch, and every
included file.

## Approval-v2

Approval-v2 is a separate, optional signed protocol. Android signs only
Desktop-issued sanitized canonical data. A challenge binds server instance, stable
host, device, challenge and approval IDs, project, optional thread, origin, visible
surface, epoch/revision, operation kind/digest, decision, and issued/expiry times.

Desktop rejects replayed, expired, revoked, disconnected, backgrounded,
wrong-host/project/thread/origin, or stale-context decisions. A context change
invalidates the challenge; with multiple eligible devices, the first valid decision
wins. Approval-v1 remains compatible for one release window.

## Threat model and mitigations

| Threat | Mitigation |
| --- | --- |
| Compromised Android renderer or malformed request | Mutual authenticated gateway, typed validation, explicit scopes, server-side authorization, and opaque server mappings. |
| Path traversal, symlink, junction, or remote-root escape | Canonical containment in each main-owned adapter; reject before read, save, or Git mutation. |
| Stale or concurrent writes | Base hash and final hash; atomic replacement; no optimistic mutation or automatic retry. |
| Stage/commit scope expansion | Exact opaque change IDs, expected status revision, reviewed staged-set digest, and main-owned lock. |
| Approval replay or confused context | Versioned canonical signature binds host/project/thread/origin/context/revision/expiry; Desktop invalidates on change. |
| Sensitive data leakage to the phone | Dedicated mobile-safe projections, bounded text, categorical activity only, and log/UI leakage tests. |
| Desktop UI interference | Explicit target services never read or mutate foreground Desktop selection; regression tests cover all mobile mutations. |
| Remote adapter incompleteness | Capability-hide the origin until its dedicated authenticated adapter passes containment and mutation tests. |

## Consequences

- QR and manual text pairing remain supported. Existing pairs use a signed upgrade;
  they do not need QR solely because this additive protocol exists.
- New APKs against old Desktop remain baseline-only; old APKs against new Desktop
  retain baseline pairing and snapshots.
- Android may persist encrypted, bounded source recovery drafts in its private
  no-backup storage, but never prompts, attachment data, commands, or raw outputs.
- The cutover is not called verified until automated gates and the local, SSH
  Workspace, Persistent Runner, compact-phone, and tablet acceptance paths pass.

## Non-goals

This decision does not authorize a mobile shell, terminal, arbitrary command
execution, raw Pi/tool event forwarding, cloud relay, Git push, broad IDE parity,
or a replacement for Desktop review and policy surfaces.
