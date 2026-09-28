# OpenPi Signal-Lattice Visual Contract

This document is the canonical visual and interaction contract for the OpenPi desktop and Android workbenches. Product behavior and authority boundaries remain defined by `AGENTS.md`, `ROADMAP.md`, and the protocol documentation.

## Principles

- The interface is a local work cockpit: immersive at its edges and quiet where people read, write, review, or compare evidence.
- Pi session state is never decorative. Queues, retries, compaction, tools, Runs, review, and Project Pulse use one consistent status language.
- Generated identity and state artwork is opaque raster imagery. Never reconstruct it with SVG, Canvas, Compose Canvas, CSS drawing, or procedural vector code.
- Lucide and Material icons are reserved for familiar controls. They are not identity artwork.
- Conversation, code, diffs, terminals, forms, and review controls use opaque, high-contrast surfaces.

## Color

Dark mode uses graphite depth with cyan and violet signal paths. Light mode is a first-class pearl/graphite system with equivalent hierarchy.

| Role | Dark | Light |
|---|---:|---:|
| Canvas | `#070A10` | `#EDF1F6` |
| Shell | `#0C111B` | `#F4F6F9` |
| Reading surface | `#111824` | `#FFFFFF` |
| Raised surface | `#202C40` | `#DCE4EE` |
| Primary text | `#F2F7FF` | `#121923` |
| Secondary text | `#9EACC1` | `#445064` |
| Cyan signal | `#46D9FF` | `#007FA3` |
| Violet signal | `#9B7BFF` | `#6750C8` |
| Success / mint | `#65E6B4` | `#087A5D` |
| Needs input / amber | `#FFC56B` | `#9A5A00` |
| Failure / coral | `#FF7F86` | `#B93E4A` |

Do not use translucent text surfaces over detailed art. Apply a controlled scrim behind navigation and shell controls, then terminate the artwork at reading surfaces.

## Typography and spacing

- Use the platform system UI stack. Code, paths, diffs, and terminal output use the existing monospace stack.
- Base spacing unit: 4px. Common steps: 4, 8, 12, 16, 24, 32px.
- Radii: 6px for controls, 10px for cards, 14px for major surfaces.
- Conversation reading width: 820px maximum. Composer width: 860px maximum.
- Compact metadata may be 11–12px; primary readable body copy must remain at least 13px desktop and respect Android font scaling.

## Artwork

Source masters live in `src/assets/signal/masters/`. Runtime images live in `src/assets/signal/runtime/` and Android `drawable-nodpi`.

The master direction is luminous dimensional glass in layered dark or pearl space, with controlled cyan/violet routes and restrained mint/amber/coral state energy. Artwork must contain no text, logos, UI chrome, watermark, decorative noise near content-safe areas, or transparency.

Project Pulse states:

- Idle: muted, complete lattice.
- Working: cyan route in motion.
- Needs input: amber decision node.
- Ready to review: violet checkpoint.
- Couldn’t finish: coral broken route.

Motion is limited to cross-fade, slow pan, or parallax of raster images. Reduced-motion mode disables nonessential movement.

## Desktop structure

- Top bar: app mark, project/branch context, active chat title, command access, connection, global actions.
- Navigator: project switching, search, pinned/running/attention grouping, and chat history. It is the only chat navigation surface.
- Center: Overview, Conversation, File, and Review. Reading and editor state remain mounted when switching.
- Inspector: Review, Files, Context. Context owns Signals, project knowledge, Project Pulse, and Improve.
- At 1280px and wider, all three regions are stable. From 960–1279px the inspector is a resumable drawer. From 900–959px both side regions are drawers and the center remains primary.

Review is the dominant completion state: summary and commit evidence in the inspector, diff in the center, and persistent request-changes context. Git mutations remain Electron-main owned.

## Android structure

- Pairing, Cockpit, Thread, and Review are destinations. Dialogs are only for confirmation; project/model/chat selection uses searchable sheets.
- Phones are single-pane. Windows 600–839dp use a 40/60 project-thread or list-review split where state permits.
- Connection state is a compact persistent strip, never a content-blocking banner.
- Active composer defaults to Steer, offers Follow up as the alternate, and keeps Stop separate.
- Review is full screen with file navigation, before/after selection, stale-diff feedback, and a bottom request-changes composer.
- Unavailable capability-gated controls are absent, not disabled.

## Accessibility

- Preserve keyboard navigation, focus restoration, visible focus, semantic labels, and reduced motion.
- Android targets are at least 48dp. Desktop compact controls must retain a usable focus ring and accessible name.
- Semantic state never relies on color alone; pair it with a label and, where appropriate, the matching Project Pulse scene.
- Validate both themes at common desktop widths, 900×600, phone widths, and 600–839dp medium windows.

## Prohibited drift

- No Heron, Runwai, forest, constellation, pet-pack, or character identity in user-facing UI.
- No custom SVG identity or state art.
- No procedural lattice graphics.
- No transparent complex artwork.
- No theme that simply filters or inverts the dark composition to create light mode.
