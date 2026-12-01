# OpenPi

> ## What this fork is / what I built / what is upstream
>
> Read this first — this repo is easy to misread.
>
> **What this is:** my (Chris Burt / QuantumHeronLabs) public snapshot of
> OpenPi, a desktop workbench for the Pi coding agent. It is a snapshot,
> not the upstream project, and not a product I originated.
>
> **What is upstream:** OpenPi originated with Huynh Gia Buu
> ([heyhuynhgiabuu/openpi](https://github.com/heyhuynhgiabuu/openpi) is
> this repo's GitHub parent) and builds on Pi, the open-source coding
> agent by Earendil Works. The workbench concept, the bulk of this code,
> and the release history below are upstream work.
>
> **What I built:** my merged upstream footprint is exactly one small
> PR — a 1-line fix, merged 2026-07-27. My substantial OpenPi work
> lives in my own private fork and is **not** in this public snapshot.
> If you are evaluating my work, do not credit me with this codebase:
> credit the upstream authors above, and see
> [task-fabric-svn](https://github.com/QuantumHeronLabs/task-fabric-svn)
> for a public repo that is mine end to end.

A desktop workbench for the [Pi coding agent](https://github.com/earendil-works/pi).

[![CI](https://github.com/QuantumHeronLabs/openpi/actions/workflows/ci.yml/badge.svg)](https://github.com/QuantumHeronLabs/openpi/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/QuantumHeronLabs/openpi?include_prereleases&label=release)](https://github.com/QuantumHeronLabs/openpi/releases)

OpenPi wraps Pi's sessions, agent events, customizations, file search, source control, diffs, and terminals in a local Electron app. It is not a fork of Pi's agent runtime; OpenPi hosts `@earendil-works/pi-coding-agent` in Electron main and presents it with a desktop UI.

![OpenPi desktop workbench screenshot](media/demo.png)

## What is Pi?

Pi is an open-source coding agent project by Earendil Works. Learn more from the upstream project:

- [earendil-works/pi on GitHub](https://github.com/earendil-works/pi)
- [Pi documentation](https://pi.dev/docs/latest)
- [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi/tree/main/packages/coding-agent)

OpenPi builds on Pi's SDK instead of reimplementing the agent runtime, session tree, tool execution, extensions, or model/provider behavior.

## Current beta surface

- **Pi sessions in a desktop shell** — session sidebar, workspace grouping, model selector, conversation stream, tool cards, and token/cost metadata.
- **Command palette** — `Shift+Cmd+P` searches commands, files, and sessions.
- **Customizations** — manage Pi Extensions, Skills, Prompts, Themes, Packages, Models, General settings, Notifications, Keybindings, Updates, and About.
- **Source control** — persistent Git panel, file tree, search, split diff viewer, and file viewer, with mutations owned by Electron main.
- **Terminal/output panel** — local PTY lifecycle through Electron main, not the renderer.
- **Pi-task delegation** — [`@heyhuynhgiabuu/pi-task`](https://github.com/heyhuynhgiabuu/pi-task) `task` tool (foreground/background, durable `conversation_id`, `TASKS.md` registry). OpenPi watches `.pi/artifacts/TASKS.md` and shows running tasks in the workbench. Copy `.pi/settings.json.example` to `.pi/settings.json` (or run `pi install npm:@heyhuynhgiabuu/pi-task`) before delegating. A bundled skill at `.pi/skills/task-tool/SKILL.md` teaches the model the correct `task_id` rules.
- **Subagent widget** — live status tray with elapsed timer, expandable detail panel, real-time activity stream, and completion notification banner.
- **@mention autocomplete** — `@` in composer shows subagents and files with visual chips, capital-case display, and keyboard navigation.
- **Agent prompt tuning** — tool description tells Pi to delegate on `@agent_name` patterns; prompts with explicit subagent identity headers.
- **OpenPi branding and release automation** — app icon, dynamic app version, CI, and tag-triggered beta builds.

## Architecture boundaries

OpenPi follows three hard boundaries:

1. **Renderer renders only.** It collects intent and displays state. It does not access the filesystem, shell, Git, SQLite, secrets, or Pi internals directly.
2. **Electron main owns desktop authority.** IPC handlers validate payloads with Zod and perform privileged actions: Pi SDK hosting, PTY, Git, SQLite, file search, app metadata, and native dialogs.
3. **Pi SDK owns agent semantics.** Session trees, compaction, queues, tools, extensions, providers, and model behavior remain Pi's responsibility.

See [`AGENTS.md`](AGENTS.md) for the full project rules and [`ROADMAP.md`](ROADMAP.md) for the beta roadmap.

## Install with Homebrew

Recommended for macOS beta users:

```sh
brew tap QuantumHeronLabs/openpi
brew install --cask openpi
```

Upgrade later with:

```sh
brew update
brew upgrade --cask openpi
```

## Install from source

Requirements:

- Node.js 22.19+
- npm
- macOS, Linux, or Windows for development builds

```bash
git clone https://github.com/QuantumHeronLabs/openpi.git
cd openpi
npm ci
npm run dev
```

## Development

```bash
npm run lint       # Biome checks
npm run typecheck  # TypeScript
npm test           # Vitest
npm run build      # Electron/Vite production build
```

Package a local unsigned beta build:

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false OPENPI_RELEASE_CHANNEL=beta \
  npx electron-builder --config electron-builder.json --dir --publish never
```

## Releases

Tagged `v*` pushes run the beta release workflow and publish a GitHub release with installers attached.

```bash
npm run release:patch -- --notes "Short release note"
npm run release:prerelease -- --preid beta --notes-file /tmp/openpi-release-notes.md
npm run release:version -- 0.2.0 --notes-file /tmp/openpi-release-notes.md
git push origin main --follow-tags
```

`CHANGELOG.md` is the release-note source of truth. The beta release workflow extracts the matching `## [x.y.z]` section and publishes that body to GitHub Releases.

## Beta caveats

**macOS — app is not notarized yet.** Homebrew can handle download/install/upgrade, but macOS Gatekeeper may still block unsigned builds on first launch. If blocked, run this once in Terminal to remove the quarantine flag:

```sh
xattr -rd com.apple.quarantine /Applications/OpenPi.app
```

Then double-click the app as normal. This will no longer be required once notarization is configured.

- macOS notarization and Windows code signing are not configured yet.
- Permission gates, workspace trust hardening, protected-path policy, and keychain-backed secrets are still active roadmap items.
- Some custom-widget accessibility diagnostics are warning-level while the desktop UI matures; concrete label/button checks remain enforced.

## Contributing

Read [`CONTRIBUTING.md`](CONTRIBUTING.md) before opening issues or pull requests. Changes that cross renderer/main/Pi SDK boundaries need extra care and tests.

## Star History

<a href="https://www.star-history.com/#QuantumHeronLabs/openpi&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=QuantumHeronLabs/openpi&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=QuantumHeronLabs/openpi&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=QuantumHeronLabs/openpi&type=Date" />
  </picture>
</a>

## License

No license selected yet — all rights reserved. License choice is pending.
