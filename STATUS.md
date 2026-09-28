# OpenPi — Current Status

Surface state of the desktop workbench as of the latest release. Not a rule surface; for project rules see `AGENTS.md`. For direction and phases see `ROADMAP.md`.

## Mission

OpenPi is a **human-enabling workbench** for [Pi](https://pi.dev) (`@earendil-works/pi-coding-agent`): make sessions **visible** and **steerable**, keep the **MIT agent core** in Pi (not a second runtime), and treat the user as the **quality gate** — aligned with Pi’s minimal harness and inspectability goals. See **Philosophy** in `ROADMAP.md`.

## Beta (v0.2.4 + unreleased)

### Release shape

- **Desktop:** OpenPi Electron is the authoritative local workbench.
- **Android:** `dev.openpi.mobile` is the single adaptive companion release for both compact phones (including the Galaxy S22) and expanded tablets (including the Galaxy Tab A9). Phone and tablet use different responsive layouts, not separate products or APKs.
- The separate `TabA9 experiment` application (`com.example.tabletexperiment`) is an experiment only. It is not an OpenPi release artifact; tablet-specific work must be consolidated into `<openpi-android-checkout>` before it is treated as part of the product.

### Current physical Android smoke target

- **Device:** Christopher's S20 Ultra.
- **APK artifact:** `<openpi-android-checkout>\app\build\outputs\apk\debug\app-debug.apk`.
- **Install path:** discover the current authorized Wireless debugging endpoint, then use `<codex-home>\skills\openpi-mobile-delivery\scripts\install-debug-apk.ps1` for verified install and launch checks.
- Wireless endpoints and pairing codes are ephemeral and are intentionally not recorded here. Refresh Wireless debugging and confirm `adb devices` before every physical smoke run.
- **2026-08-09 partial physical evidence:** verified installer discovery, install/launch, Tailscale return, retained pairing, live Desktop heartbeat, and compact project → chat → Back navigation on the S20. Connected instrumentation, mutation/context-action coverage, rotation/font/navigation-mode coverage, and the physical tablet path remain unverified.

### Shipped

- Secure Electron main/preload boundary (Zod IPC, sandboxed renderer, main-owned FS/PTY/Git).
- Pi session host: streaming conversation, model controls, steer/follow-up queues, abort, fork, rename.
- Concurrent session host: up to three isolated live Pi workers, per-thread renderer snapshots, safe capacity refusal, and retained background progress across chat switches.
- Workspace/session sidebar: search/sort/group, pin/archive, token/cost badges, Git branch metadata.
- Persistent Projects → Chats sidebar with all-project visibility, per-chat running indicators, and hover metadata cards.
- Customizations: Extensions, Skills, Prompts, Themes, Packages, Settings, General, Keybindings.
- Command palette (`⇧⌘P`): commands, `fff` files, sessions.
- Git panel, file tree/search, CM6 file viewer, split diff viewer (main-owned Git).
- Terminal/output panel: multi-tab PTY, renameable tabs, exit indicators.
- **Trust (Phase 6):** workspace trust, extension/package install confirms, protected paths, high-risk shell/Git mutation prompts, secret redaction, diagnostics export bundle, SQLite hardening.
- **Pi-task delegation:** `@heyhuynhgiabuu/pi-task` `task` tool; `.pi/artifacts/TASKS.md` tray + live task widget; click a `task` tool row to navigate to the sub-session; install via Pi packages (`pi install npm:@heyhuynhgiabuu/pi-task`).
 - Conversation polish: live token counter (streaming), code line numbers, tool cards.
- Pi Signals: mentor-mode, evidence-backed inline cards with confidence/basis labels, a session digest, and an explicit project notebook.
- Signal-Lattice UI cutover: bundled **OpenPi Signal Dark** and **OpenPi Signal Light** themes, opaque Imagegen shell and Project Pulse scenes, an Overview surface, consolidated Review/Files/Context inspector, simplified active composer, and Project Pulse/Activity Grid naming across the desktop shell.
- **Desktop responsiveness (unreleased):** deferred heavy workbench surfaces reduce the initial renderer chunk by 45.2%; isolated three-run medians improved 200-message rendering by 9.7%, new-workspace switching by 13.9%, and Mobile Access status IPC p95 by 95.1%. Startup improved 3.2%; cached thread switching remained near 100 ms and is not claimed as a gain. Raw measurements and method are recorded in `docs/decisions/2026-08-14-desktop-performance.md`.
- **Remote projects:** Add Project distinguishes **SSH Workspace** (local Pi/model catalog, remote tools) from **Persistent Remote Runner** (VPS Pi/runtime). New projects default to SSH Workspace; existing projects remain runners. The project rail and top bar identify the active execution source.
- **Workspace stabilization (unreleased):** local non-Git folders retain their filesystem tree without Git metadata; Pi event/statistics failures are isolated from the conversation; SSH Workspace transport has validated requests, bounded deadlines, SFTP reuse for structured operations, fixed-shell file discovery, cancellation, correlated lifecycle logs, and direct-result envelope handling.
- **Durable Runs (experimental):** Ask/Run intent, V2 persisted state/event records, settlement-gated continuations, worker-loss lease reconciliation, queued checkout conflicts, local/Persistent Runner control tools, status/input/pause cards, and bounded tool evidence are staged. Full SSH smoke coverage, managed-worktree conflict UX, authoritative Git/diff receipts, runner lease/replay protocol, and notification routing remain incomplete. Ask is the supported path while the workspace stabilization gate is open.
- **Android remote companion (unreleased beta):** opt-in Tailscale-only Mobile Access with confirmed v2 QR and manual-text pairing, revocable scoped devices, opaque project/thread identities, sanitized paginated catalogs and snapshots, retained-event replay, durable request deduplication, and v1 read compatibility. Trusted workspaces support policy-gated Prompt, Queue, Steer, abort, and Durable Run input across live or rehydrated local, SSH Workspace, and Persistent Runner chats without changing the desktop foreground thread. Android also exposes pinned/archived/search views, idle-only model/thinking selection, bounded review summaries/diffs, and line-range request-changes comments. Goal lifecycle schemas, RunManager-backed Desktop handlers, sanitized Goal projection, and capability-gated Android controls are wired. Side now has a process-free linked fork, enforced read-only policy, persisted opaque parent mapping, and explicit bounded parent handoff. Desktop attachment begin/chunk/commit/cancel is bounded, hash/MIME-validated, opaque, expiring, and revocation-aware; committed IDs now resolve in main to Pi-native image content or explicitly delimited text, while Android offers a capability-gated picker with progress/cancel and sends only opaque IDs. The first mobile editor/save tranche is now implemented and automated-verified: named signed editor scopes, bounded workspace reads, stale-safe saves, Android Files/FileEditor, encrypted recovery drafts with durable purge barriers, canonical-local read-only Git status/diff review, and the local v7 exact-ID Stage/Unstage Desktop server, Android decoder, and capability-gated Android controls. It remains unreleased pending physical phone/tablet smoke coverage. Exact reviewed Git commit remains pending; SSH Workspace and Persistent Runner Git adapters stay capability-hidden. Goal/Side physical-device verification, resources, environment setup, notifications, and voice remain gated until their full end-to-end tests pass.
 - Agent review: unified Review tab now has a source dropdown for `Git changes` vs `Last turn changes`; last-turn mode uses agent snapshots, file accordions, proper diff rendering, Keep/Revert/Revert all, coalesces repeated edits per file, and supports diff line comments with hover `+`, content-row multi-select, saved annotations, composer chips, and structured `<file_comment>` prompt context.
 - CI: PR/main checks; tag-triggered beta releases (macOS/Windows/Linux). **Signing/notarization not configured.**

### Next (Phase 7 — see ROADMAP)

- **P0:** `npm test` coverage for critical paths, hunk-level/pre-apply diff polish, **live token/cost per turn** while streaming.

- **P1:** Session tree map v2, subagent card polish.
- **P2:** Auto-updater release validation after signing.

## Known constraints

- macOS primary; other platforms less tested.
- Packaging via `electron-builder`; in-app updates are wired but unsigned release channels remain unsuitable for broad rollout.
- Single-user, local-only, no cloud sync.
- Remote workbench routing remains partially staged. SSH Workspace Pi tools and file-tree/file-read paths use the main-owned SSH transport without local fallback; end-to-end remote Git, terminal, formatting, and watcher coverage is still required before calling the full workbench verified.
- Durable Run orchestration is experimental and must not be treated as a background-agent guarantee. Automatic continuation, checkout ownership, and recovery need the verification gate recorded in `docs/decisions/2026-07-26-durable-run-orchestration.md`.
- The Android remote companion remains a personal, live-desktop beta. Mobile worktree creation is an opaque, Desktop-approval-backed operation; Side and Goal are wired behind capabilities but still require full physical-device and policy verification. Desktop attachment upload validation is present, but Android upload UI and Pi prompt integration remain incomplete; resources, environment setup, notifications, and voice remain gated. Local chat creation and idle mode changes support persisted Ask or read-only Plan mode; compaction, rename, pin/unpin, inactive archive/restore, bounded review diffs, line-range request-changes comments, and process-free Side creation/handoff are capability-gated main-owned operations. Goal controls remain hidden unless the server advertises their RunManager-backed capabilities. The first mobile file editor/save surface, canonical-local read-only Git review, and local v7 exact-ID Stage/Unstage Desktop server, Android decoder, and capability-gated Android controls are implemented and automated-verified, but unreleased: Electron main remains the only filesystem/Git executor; Android uses opaque targets, bounded project-relative data, named scope upgrades, containment checks, stale-safe saves, durable recovery-draft purging, fresh connection-bound Git authority, and revision-pinned status/diffs. Exact reviewed Git commit, SSH Workspace/Persistent Runner Git adapters, and physical phone/tablet gates remain before this is a complete editor/Git-review cutover. There is no public relay, LAN fallback, cloud push, raw shell, mobile terminal, direct filesystem/Git API, or second Pi runtime.
- Diagnostic export includes a bounded, redacted lifecycle journal, worker snapshot, and Run snapshot. It excludes prompts, file contents, provider headers, credentials, and full shell commands.
- Pi defaults to **YOLO**; OpenPi adds **optional** desktop policy rails — users can still install Pi [example extensions](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions) for TUI-style gates.

## References

- Pi posts: [coding agent](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/), [slow down](https://mariozechner.at/posts/2026-03-25-thoughts-on-slowing-the-fuck-down/), [Earendil](https://mariozechner.at/posts/2026-04-08-ive-sold-out/)
- Upstream: [earendil-works/pi](https://github.com/earendil-works/pi), [pi.dev](https://pi.dev)
