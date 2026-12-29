import type { Job, Policy, Run, Scenario, Tick, Result } from './types'
export const policies: Policy[] = ['binpack', 'spread', 'fit']
export const labels = { binpack: 'Binpack', spread: 'Spread', fit: 'Fit' }
export const names = [
  'A · 整机保留',
  'B · 双任务并行',
  'C · 等待持平',
  'D · 保留三卡空间',
  'E · 先验偏差',
]
export function preset(i: number): Scenario {
  const demand = [
    [1, 1, 4],
    [1, 1, 3, 3],
    [1, 1, 3],
    [1, 1, 1, 2, 3],
    [1, 1, 1, 1, 2, 2],
  ][i]
  return {
    cluster: {
      worker_count: 2,
      gpus_per_worker: 4,
      worker_cpu_millicores: 32000,
      worker_memory_mb: 131072,
      worker_concurrency: 64,
    },
    fit_target: i >= 3 ? 3 : 0,
    jobs: demand.map((gpu_count, n) => ({
      id: n + 1,
      arrival_time: i >= 3 ? n : n < 2 ? 0 : 1,
      duration_seconds: i >= 3 ? 10 : n < 2 ? 10 : 1,
      gpu_count,
      cpu_millicores: gpu_count * 2000,
      memory_mb: gpu_count * 8192,
      priority: 0,
    })),
  }
}
export const num = (n: number) => Number(n.toFixed(3)).toString()
export const nodeName = (id: number) => 'N' + String(id + 1).padStart(2, '0')
export const jobColor = (id: number) =>
  ['#76abff', '#b19afb', '#56dfbf', '#f7a17b', '#eb91c2', '#c0dc78'][(id - 1) % 6]
export const byPriority = (a: Job, b: Job) =>
  b.priority - a.priority || a.arrival_time - b.arrival_time || a.id - b.id
export function decisions(r: Result) {
  return r.events.filter((e) => e.kind === 'wait' || e.kind === 'place')
}
export function divergence(left: Result, right: Result) {
  const a = decisions(left),
    b = decisions(right)
  return (
    a.find(
      (e, i) =>
        !b[i] ||
        e.job !== b[i].job ||
        e.node !== b[i].node ||
        e.time !== b[i].time ||
        e.kind !== b[i].kind,
    ) ?? b[a.length]
  )
}
export function jobSpan(r: Result, id: number) {
  const place = r.events.find((e) => e.kind === 'place' && e.job === id)
  const end = r.events.find((e) => e.kind === 'finish' && e.job === id)
  return { place, end }
}
export type Frame = {
  time: number
  nodes: (number | null)[][]
  queue: Job[]
  frag: number
  free: number[]
  until: number
}
// Only committed events change placement. Slot positions denote counts, not physical devices.
export function frames(s: Scenario, r: Result) {
  const nodes = Array.from({ length: s.cluster.worker_count }, () =>
    Array<number | null>(s.cluster.gpus_per_worker).fill(null),
  )
  const jobs = new Map(s.jobs.map((j) => [j.id, j]))
  const pending = new Set<number>()
  const out: Frame[] = []
  function record(time: number, until: number) {
    const free = nodes.map((row) => row.filter((x) => x === null).length)
    const queue = Array.from(pending, (id) => jobs.get(id)!).sort(byPriority)
    const frag = queue.length ? free.reduce((v, f) => v + (f < queue[0].gpu_count ? f : 0), 0) : 0
    out.push({ time, until, nodes: nodes.map((row) => row.slice()), queue, frag, free })
  }
  if (r.events[0]?.time > 0) record(0, r.events[0].time)
  r.events.forEach((e, i) => {
    if (e.kind === 'arrive' || e.kind === 'preempt') pending.add(e.job)
    if (e.kind === 'place') {
      pending.delete(e.job)
      const row = nodes[e.node!]
      for (let n = 0; n < jobs.get(e.job)!.gpu_count; n++) {
        const slot = row.indexOf(null)
        if (slot < 0) throw Error('轨迹超出节点容量')
        row[slot] = e.job
      }
    }
    if (e.kind === 'finish' || e.kind === 'preempt') {
      nodes[e.node!] = nodes[e.node!].map((v) => (v === e.job ? null : v))
    }
    const next = r.events[i + 1]?.time
    if (next !== e.time) record(e.time, next ?? e.time)
  })
  return out
}
export const at = (fs: Frame[], t: number) => fs.findLast((f) => f.time <= t) ?? fs[0]
export const reason: Record<string, string> = {
  gpu: '单机卡数不足',
  memory: '内存不足',
  cpu: 'CPU 不足',
  concurrency: '并发已满',
}
export function explain(e: Tick, job: Job) {
  if (e.kind === 'place') return nodeName(e.node!) + ' 分配 ' + job.gpu_count + ' 卡'
  if (!e.candidates.length) return '缺少候选记录'
  const free = e.candidates.map((c) => c.free),
    max = Math.max(...free),
    sum = free.reduce((a, b) => a + b, 0)
  if (max < job.gpu_count)
    return sum >= job.gpu_count
      ? '空闲 ' + sum + ' 卡，单机最多 ' + max + ' 卡'
      : '全局仅余 ' + sum + ' 卡'
  return [...new Set(e.candidates.map((c) => reason[c.reason ?? '']).filter(Boolean))].join('、')
}
export function experimentTime(run: Run, pair: Policy[]) {
  const times = [
    ...new Set([0, ...pair.flatMap((p) => run.results[p].events.map((e) => e.time))]),
  ].sort((a, b) => a - b)
  const blocked = pair
    .flatMap((p) => run.results[p].events.filter((e) => e.kind === 'wait'))
    .sort((a, b) => a.time - b.time)[0]
  const job = blocked?.job ?? run.input.jobs.at(-1)!.id
  return {
    times,
    job,
    time: blocked?.time ?? run.input.jobs.at(-1)!.arrival_time,
    end: times.at(-1) ?? 0,
  }
}
export async function compare(
  s: Scenario,
  signal: AbortSignal,
  include_trace = true,
): Promise<Run> {
  const res = await fetch('./lab/v1/compare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scenario: s, include_trace }),
    signal,
  })
  if (!res.headers.get('content-type')?.includes('json')) throw Error('实验服务未就绪，请重新启动')
  const data = await res.json()
  if (!res.ok) throw Error(data?.error?.message ?? '计算失败')
  if (
    data.schema_version !== 'lab.v1' ||
    data.execution_mode !== 'simulation' ||
    !policies.every((p) => data.results?.[p]?.summary)
  )
    throw Error('服务版本不匹配')
  return data
}
