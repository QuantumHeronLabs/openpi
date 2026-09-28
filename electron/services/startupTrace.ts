import fs from 'node:fs'

const enabled = process.env.OPENPI_PERF_TRACE === '1'
const traceFile = process.env.OPENPI_PERF_TRACE_FILE
const launchedAt = performance.now()
let previousAt = launchedAt

export function markStartup(label: string): void {
  if (!enabled) return
  const now = performance.now()
  const line = JSON.stringify({
    label,
    elapsedMs: Math.round(now - launchedAt),
    phaseMs: Math.round(now - previousAt),
  })
  console.log(`[openpi:perf] ${line}`)
  if (traceFile) fs.appendFileSync(traceFile, `${line}\n`)
  previousAt = now
}
