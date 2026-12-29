import { test } from 'node:test'
import assert from 'node:assert/strict'
import { at, decisions, divergence, frames } from './model.ts'
import type { Job, Result, Scenario, Summary, Tick } from './types.ts'

const zero: Summary = {
  fragmented_gpu_seconds: 0,
  fragmentation_events: 0,
  makespan_seconds: 0,
  average_queue_latency_seconds: 0,
  utilization_percent: 0,
  p95_queue_latency_seconds: 0,
  peak_active_workers: 0,
  completed_jobs: 0,
}
const job = (id: number, gpu: number, t = 0, priority = 0): Job => ({
  id,
  arrival_time: t,
  duration_seconds: 10,
  gpu_count: gpu,
  cpu_millicores: gpu * 2000,
  memory_mb: gpu * 8192,
  priority,
})
const sc = (jobs: Job[], workers = 2, gpus = 4): Scenario => ({
  cluster: {
    worker_count: workers,
    gpus_per_worker: gpus,
    worker_cpu_millicores: 32000,
    worker_memory_mb: 131072,
    worker_concurrency: 64,
  },
  jobs,
  fit_target: 0,
})
const ev = (time: number, kind: Tick['kind'], id: number, node: number | null = null): Tick => ({
  time,
  kind,
  job: id,
  node,
  candidates: [],
})
const res = (events: Tick[]): Result => ({ summary: zero, events, trace_available: true })

test('同刻先完成后分配与容量守恒', () => {
  const s = sc([job(1, 4, 0), job(2, 4, 10)], 1, 4)
  const fs = frames(
    s,
    res([
      ev(0, 'arrive', 1),
      ev(0, 'place', 1, 0),
      ev(10, 'finish', 1, 0),
      ev(10, 'arrive', 2),
      ev(10, 'place', 2, 0),
    ]),
  )
  assert.equal(fs.length, 2)
  assert.equal(fs[0].until, 10)
  assert.deepEqual(fs[0].nodes[0], [1, 1, 1, 1])
  assert.deepEqual(fs[1].nodes[0], [2, 2, 2, 2])
  for (const f of fs) {
    f.nodes.forEach((row, i) => assert.equal(row.filter((v) => v !== null).length + f.free[i], 4))
  }
  assert.throws(
    () =>
      frames(
        s,
        res([
          ev(0, 'arrive', 1),
          ev(0, 'place', 1, 0),
          ev(10, 'arrive', 2),
          ev(10, 'place', 2, 0),
          ev(10, 'finish', 1, 0),
        ]),
      ),
    /轨迹超出节点容量/,
  )
})

test('等待队列按优先级、到达时间与编号排序', () => {
  const s = sc([job(4, 2, 2, 1), job(3, 2, 1, 1), job(2, 2, 1, 1), job(1, 2, 5, 2)], 1, 1)
  const fs = frames(
    s,
    res([
      ev(1, 'arrive', 3),
      ev(1, 'arrive', 2),
      ev(2, 'arrive', 4),
      ev(5, 'arrive', 1),
      ev(5, 'wait', 1),
    ]),
  )
  assert.deepEqual(
    fs[fs.length - 1].queue.map((j) => j.id),
    [1, 2, 3, 4],
  )
})

test('碎片口径含过载与逐帧容量守恒', () => {
  const s = sc([job(1, 1, 0), job(2, 1, 0), job(3, 4, 1), job(4, 3, 2)], 2, 4)
  const fs = frames(
    s,
    res([
      ev(0, 'arrive', 1),
      ev(0, 'place', 1, 0),
      ev(0, 'arrive', 2),
      ev(0, 'place', 2, 1),
      ev(1, 'arrive', 3),
      ev(1, 'wait', 3),
      ev(2, 'arrive', 4),
      ev(2, 'place', 4, 0),
      ev(3, 'finish', 2, 1),
      ev(4, 'place', 3, 1),
    ]),
  )
  assert.deepEqual(
    fs.map((f) => f.frag),
    [0, 6, 3, 0, 0],
  )
  assert.deepEqual(fs[2].free, [0, 3])
  for (const f of fs) {
    f.nodes.forEach((row, i) => assert.equal(row.filter((v) => v !== null).length + f.free[i], 4))
  }
})

test('首个分歧仅比较决策事件', () => {
  const a = res([
    ev(0, 'arrive', 1),
    ev(0, 'place', 1, 0),
    ev(1, 'place', 2, 0),
    ev(5, 'finish', 1, 0),
  ])
  const same = res([ev(0, 'place', 1, 0), ev(1, 'place', 2, 0)])
  const b = res([ev(0, 'place', 1, 0), ev(1, 'place', 2, 1)])
  assert.equal(divergence(a, same), undefined)
  assert.deepEqual(divergence(a, b), ev(1, 'place', 2, 0))
  assert.deepEqual(divergence(a, res([ev(0, 'place', 1, 0)])), ev(1, 'place', 2, 0))
})

test('空轨迹返回空帧且辅助查询安全', () => {
  const empty = res([])
  assert.deepEqual(frames(sc([]), empty), [])
  assert.deepEqual(decisions(empty), [])
  assert.equal(divergence(empty, empty), undefined)
  assert.equal(at([], 0), undefined)
})
