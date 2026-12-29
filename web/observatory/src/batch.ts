import type { Scenario, Run, Policy } from './types'

export function workload(base: Scenario, seed: number): Scenario {
  const c = base.cluster
  let state = seed >>> 0,
    arrival = 0
  // Mix adjacent seeds before the first LCG draw (MurmurHash3 fmix32).
  state = Math.imul(state ^ (state >>> 16), 0x85ebca6b)
  state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35)
  state ^= state >>> 16
  function draw(n: number) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 4294967296) * n)
  }
  const jobs = Array.from({ length: 16 }, (_, i) => {
    const gpu_count = 1 + draw(c.gpus_per_worker)
    if (i) arrival += draw(4)
    return {
      id: i + 1,
      arrival_time: arrival,
      gpu_count,
      duration_seconds: 2 + draw(19),
      priority: 0,
      cpu_millicores: Math.min(gpu_count * 2000, c.worker_cpu_millicores),
      memory_mb: Math.min(gpu_count * 8192, c.worker_memory_mb),
    }
  })
  return { ...base, jobs }
}
export function distribution(runs: Run[], p: Policy) {
  const waits: number[] = []
  let duration = 0,
    allocated = 0,
    strict = 0,
    legacy = 0
  for (const run of runs) {
    const { events, summary, blocking } = run.results[p]
    if (!blocking) throw Error('需要完整轨迹与阻塞诊断')
    duration += summary.makespan_seconds
    allocated += summary.utilization_percent * summary.makespan_seconds
    legacy += summary.fragmented_gpu_seconds
    strict += blocking.strict_gpu_seconds
    for (const j of run.input.jobs) {
      const start = events.find((e) => e.kind === 'place' && e.job === j.id)
      if (!start) throw Error('缺少放置记录')
      waits.push(start.time - j.arrival_time)
    }
  }
  waits.sort((a, b) => a - b)
  const q = (v: number) => waits[Math.ceil(v * waits.length) - 1]
  return {
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    jobsPerSecond: waits.length / duration,
    duration,
    allocatedPercent: allocated / duration,
    strict,
    legacy,
    waits,
  }
}
