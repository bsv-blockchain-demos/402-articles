export interface StageClock {
  mark(name: string): void
  durations(): Record<string, number>
}

export function stageClock(): StageClock {
  const started = performance.now()
  let previous = started
  const stages: Record<string, number> = {}
  return {
    mark(name) {
      const now = performance.now()
      stages[name] = now - previous
      previous = now
    },
    durations() {
      return { ...stages, total: performance.now() - started }
    }
  }
}

export function traceHeader(outcome: string, stages: Record<string, number>, reason?: string): string {
  const parts = Object.entries(stages)
    .filter(([name]) => name !== 'total')
    .map(([name, ms]) => `${name}=${Math.max(0, Math.round(ms))}`)
  const detail = reason ? `;reason=${reason.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 80)}` : ''
  return `${outcome};${parts.join(',')}${detail}`
}
