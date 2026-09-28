# Desktop performance evidence

## Scope

This slice measures the five owner-visible Desktop flows named in the cross-device goal. It compares baseline commit `a0c8c872967c` with the candidate using the same production build, isolated Electron profile/cache/Pi directory, E2E fixture, and `scripts/measure-desktop-performance.mjs` harness. Each value is wall-clock milliseconds from three independent launches on the same Windows host.

The candidate defers Homescreen, Terminal, file preview, review, and Customizations code until requested. It also caches verified local Tailscale addresses for 15 seconds on read-only status projections. Gateway binding, reconnect, and address authorization always force a fresh Tailscale check.

## Results

| Flow | Baseline raw | Candidate raw | Median change |
|---|---:|---:|---:|
| Startup to painted shell | 6545.7, 5222.2, 5251.7 | 5083.7, 5097.3, 5058.7 | 5251.7 → 5083.7 (-3.2%) |
| Resume to painted conversation | 218.7, 24.6, 36.0 | 34.3, 34.4, 34.6 | 36.0 → 34.4 (-4.4%) |
| Render 200-message activity | 3179.3, 2427.8, 2525.7 | 2281.2, 2277.6, 2491.7 | 2525.7 → 2281.2 (-9.7%) |
| Cached thread switch | 124.8, 98.1, 95.8 | 104.9, 139.5, 97.8 | 98.1 → 104.9 (+6.9%) |
| New-workspace switch | 3724.2, 2700.4, 2414.3 | 2429.9, 2326.2, 2221.8 | 2700.4 → 2326.2 (-13.9%) |
| Mobile status IPC p50 | 51.2, 68.0, 51.3 | 1.2, 0.7, 0.5 | 51.3 → 0.7 (-98.6%) |
| Mobile status IPC p95 | 117.9, 135.8, 100.9 | 8.0, 5.8, 1.0 | 117.9 → 5.8 (-95.1%) |

The baseline initial renderer JavaScript was 6735.96 kB. The candidate initial chunk is 3693.15 kB, a 45.2% reduction; deferred chunks load only on use. The 200-message case mounts four virtualized message rows in both builds.

Candidate main-process tracing reached `window_created` in 231–256 ms. The remaining startup time is dominated by renderer load/session readiness rather than Electron-main service construction.

Cached thread switching was already near 100 ms and did not improve; the measured 6.8 ms median regression is within launch variance and is not claimed as a gain. Resume is similarly fast and noisy. The material improvements are smaller initial renderer work, long-activity rendering, new-workspace switching, and bridge status updates.

## Reproduction

1. Run `npm run build` in the checkout under test.
2. Run `npm run measure:desktop` three times.
3. Compare medians and retain every raw result, including cold-start outliers.

The harness creates and removes its own temporary profile, cache, workspaces, and Pi session directory. It does not write to real Pi user-session storage and does not launch a persistent Desktop instance.
