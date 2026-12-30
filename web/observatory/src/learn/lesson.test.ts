import { test } from 'node:test'
import assert from 'node:assert/strict'
import { currentGuide, samples } from './lessons.ts'
import { lab, orbit, storm } from './records.ts'
import { glossary, references } from './library.ts'
import { keyText, miniKey, type Board } from './guide.ts'
import { moments } from './placement.ts'
import { controlGuide, orbitGuide, ratingGuide } from './orbit.ts'
import { decisionGuide, gatewayGuide, stormGuide } from './live.ts'
import type { Run } from '../types.ts'
import type { Action } from '../orbit/model.ts'

const guides = samples()
const free = (b: Board) => b.nodes!.map((row) => row.slots.filter((s) => s === null).length)

test('all lessons, both ORBIT policies and their explanations have verifiable references', () => {
  for (const lesson of [...Object.values(guides), guides.orbit.other!]) {
    assert.ok(lesson.count > 0)
    for (let i = 0; i < lesson.count; i++) {
      const step = lesson.step(i)
      assert.ok(
        step.basis && step.rule && step.example && step.question && step.answer && step.limit,
      )
      assert.doesNotMatch(JSON.stringify(step), /undefined|NaN|Infinity/)
      assert.ok(step.refs.length && step.terms.length)
      for (const term of step.terms) assert.equal(glossary[term].filter(Boolean).length, 6)
      for (const ref of step.refs) {
        const { sha, path, test, fn, line } = references[ref]
        assert.match(sha, /^[0-9a-f]{40}$/)
        assert.ok(path && test && fn && line > 0)
      }
    }
  }
})

test('same-second actions survive, in order, with no reordering across streams', () => {
  for (const scenario of lab as Run[]) {
    const { binpack, spread, fit } = scenario.results
    for (const other of [spread, fit]) {
      const right = other.events
      const left = binpack.events
      const steps = moments(left, right)
      assert.deepEqual(
        steps.flatMap((s) => (s.first ? [s.first] : [])),
        left,
      )
      assert.deepEqual(
        steps.flatMap((s) => (s.second ? [s.second] : [])),
        right,
      )
      assert.deepEqual(
        steps.slice(0, 4).map((s) => s.time),
        [0, 0, 0, 0],
      )
      assert.equal(steps.at(-1)!.a, left.length)
      assert.equal(steps.at(-1)!.b, right.length)
    }
  }
  assert.deepEqual(moments([], []), [])
})

test('preset A preserves full keys, occupancy, wait state and terminal totals on the shorter side', () => {
  const a = guides.start
  assert.equal(a.jump, 3)
  assert.equal(a.count, 11)
  assert.deepEqual(a.step(1).boards.map(free), [
    [4, 4],
    [4, 4],
  ])
  assert.deepEqual(a.step(2).boards.map(free), [
    [3, 4],
    [3, 4],
  ])
  const split = a.step(a.jump).boards
  assert.deepEqual(
    split.map((b) => b.focus),
    ['N01', 'N02'],
  )
  assert.equal(split[0].rows![0][2], '(-0.5, -0.125, -0.125, 0)')
  assert.equal(split[1].rows![1][2], '(0.25, 0, 0, 1)')
  assert.deepEqual(a.step(5).boards.map(free), [
    [2, 0],
    [3, 3],
  ])
  assert.match(a.step(5).boards[1].result, /空闲 6 卡，单机最多 3 卡/)
  assert.match(a.step(6).boards[1].note!, /J3/)
  const [left, right] = a.step(a.count - 1).boards
  assert.match(left.note!, /旧碎片指标 0 卡秒.*J3 共等 0 秒/)
  assert.match(right.note!, /旧碎片指标 54 卡秒.*J3 共等 9 秒/)
  const selected = currentGuide({
    mode: 'lab',
    run: lab[0] as Run,
    pair: ['binpack', 'spread'],
    time: 1,
    job: 3,
  })
  assert.equal(selected.start, 5)
})

test('preset B reverses the comparison and Fit uses its own leading loss', () => {
  const b = guides.reverse
  const end = b.step(b.count - 1).boards
  assert.match(end[0].note!, /3 卡秒.*J4 共等 1 秒/)
  assert.match(end[1].note!, /0 卡秒.*J4 共等 0 秒/)
  const fit = currentGuide({
    mode: 'lab',
    run: lab[0] as Run,
    pair: ['fit', 'spread'],
    time: 0,
    job: 2,
  })
  assert.match(fit.step(3).boards[0].formula!, /\(L, −D, −C, −M, id\)/)
})

test('Mini trace distinguishes recorded choose_placement calls from hypothetical reservations', () => {
  const m = guides.mini
  const [left, right] = m.step(1).boards
  assert.deepEqual(free(left), [4, 2, 0])
  assert.equal(left.rows![1][2], '(0, -1, -0.25, -0.25)')
  assert.equal(right.rows![0][2], '(0.5, 0, 0)')
  assert.equal(right.rows![1][2], '(1, 0, 1)')
  assert.match(right.rows![2][2], /insufficient_gpu/)
  assert.match(left.note!, /GPU-B-2、GPU-B-3/)
  assert.match(right.note!, /GPU-A-0、GPU-A-1/)
  assert.match(m.step(2).basis, /假设预留/)
  assert.match(m.step(3).basis, /假设续算/)
  assert.deepEqual(m.step(3).boards.map(free), [
    [4, 0, 0],
    [2, 2, 0],
  ])
  assert.deepEqual(
    m.step(4).boards.map((b) => b.focus),
    ['A', undefined],
  )
  assert.deepEqual(m.step(5).boards.map(free), [
    [0, 0, 0],
    [2, 2, 0],
  ])
})

test('ORBIT keeps only the winner key at start and labels each mapping', () => {
  const g = guides.orbit
  assert.equal(g.jump, 12)
  assert.equal(g.step(0).boards[0].formula, undefined)
  assert.match(g.step(12).title, /task-000008/)
  assert.match(g.step(12).boards[0].formula!, /0, -0.5, -0.08333333333333333, -0.015625/)
  assert.match(g.other!.step(12).boards[0].formula!, /\(0.25, 0, 0\)/)
  assert.match(g.step(15).detail, /队序 4/)
  assert.match(g.step(15).title, /task-000006/)
  const unexpected = orbitGuide(
    {
      policy: 'research',
      mapping_fidelity: 'lab_research_only',
      scenario_digest: 'unknown',
      seed: 1,
      jobs: [],
      trace: [{ time: 0, event: 'NEW_EVENT', nodes: [] }],
    },
    'local',
  )
  assert.equal(unexpected.step(0).boards[0].formula, undefined)
  assert.equal(unexpected.jump, undefined)
  assert.match(unexpected.step(0).title, /NEW_EVENT/)
})

test('approval history keeps versions, replays, fault and rollback distinct, rejects bad clocks', () => {
  const g = guides.control
  assert.equal(g.count, 8)
  assert.match(g.step(2).boards[0].headers![2], /当前侧/)
  assert.match(g.step(3).boards[0].result, /v1/)
  assert.match(g.step(4).boards[0].result, /75%/)
  assert.match(g.step(5).title, /故障/)
  assert.match(g.step(6).boards[0].result, /v2/)
  assert.match(g.step(7).boards[0].result, /91.67%/)
  const action = structuredClone(orbit.actions[0]) as Action
  assert.equal(action.kind, 'replay')
  action.data.clock_retries = 1
  assert.match(controlGuide([action], 'test').step(0).title, /时钟回拨/)
})

test('replay and fault reservations keep zero, residuals and missing evidence distinct', () => {
  const g = guides.control
  for (const i of [0, 4, 7]) assert.match(g.step(i).detail, /活动预留 0$/)
  assert.deepEqual(g.step(5).boards[0].rows, [
    ['故障期间', '12', '12', '0'],
    ['恢复后', '12', '12', '0'],
  ])
  const actions = structuredClone(orbit.actions) as Action[]
  const replay = actions[0]
  const fault = actions[5]
  assert.equal(replay.kind, 'replay')
  assert.equal(fault.kind, 'fault')
  assert.ok(fault.data.impaired && fault.data.recovered)
  replay.data.active_reservations = 1
  delete fault.data.impaired.active_reservations
  fault.data.recovered.active_reservations = 2
  const changed = controlGuide(actions, 'new')
  assert.match(changed.step(0).detail, /活动预留 1$/)
  assert.deepEqual(changed.step(5).boards[0].rows, [
    ['故障期间', '12', '12', '未记录'],
    ['恢复后', '12', '12', '2'],
  ])
  delete replay.data.active_reservations
  assert.match(controlGuide(actions, 'old').step(0).detail, /活动预留 未记录$/)
})

test('missing metrics, unknown policy, stale snapshots and absent evidence do not invent a decision', () => {
  assert.equal(miniKey('unknown'), '')
  assert.equal(keyText([Number.NaN]), '未记录评分')
  const item = {
    id: 'a',
    created_at: 't',
    policy: 'binpack',
    worker_id: null,
    reason: null,
    outcome: 'rejected',
    effective_priority: 0,
    snapshot: null,
  }
  const partial = decisionGuide(item, true)
  assert.match(partial.evidence, /部分尝试/)
  assert.match(partial.step(0).boards[0].result, /缺少快照/)
  const unknown = decisionGuide(
    {
      ...item,
      snapshot: {
        policy_version: 'v99',
        worker_count: 1,
        captured_at: 't',
        truncated: true,
        candidates: [],
        request: {
          cpu_millicores: 1,
          memory_mb: 1,
          gpu_count: 0,
          gpu_memory_mb: 0,
          gpu_model: null,
          runtime_type: 'docker',
        },
      },
    },
    false,
  )
  assert.equal(unknown.step(0).boards[0].formula, undefined)
  assert.match(unknown.step(0).boards[0].result, /候选已截断/)
  const rating = ratingGuide(
    {
      baseline: 'a',
      pareto: [],
      recommended: null,
      ranking: [{ policy: 'b', score: null, eligible: false, reasons: ['missing'], metrics: {} }],
    },
    'test',
  )
  assert.match(rating.step(0).boards[0].result, /综合分 —/)
})

test('STORM preserves original event numbers and never equates healing with verified recovery', () => {
  const g = guides.storm
  assert.deepEqual(
    storm.map((e) => e.seq),
    [54, 55, 64, 155, 200],
  )
  assert.match(g.step(2).boards[0].formula!, /节点利用率/)
  assert.match(g.step(3).title, /已核验恢复/)
  assert.deepEqual(
    g.step(4).boards[0].rows!.map((r) => r[2]),
    ['2', '0'],
  )
  const heal = stormGuide(
    [{ seq: 1, at_ms: 20, kind: 'recovery', detail: { verified: false } }],
    'test',
  )
  assert.match(heal.step(0).title, /仍待健康核验/)
})

test('gateway keeps equal-time observations and lifecycle lookup uses sequence', () => {
  const g = gatewayGuide(
    [
      { stage: 'first_chunk', elapsed_ms: 5, label: '首包' },
      { stage: 'first_token', elapsed_ms: 5, label: '首文本' },
    ],
    1,
  )
  assert.match(g.step(1).detail, /间隔 0 ms/)
  const events = [2, 7].map((sequence) => ({
    sequence,
    event_type: 'task.queued',
    status: 'queued',
    from_status: null,
    created_at: 't',
    execution_id: null,
  }))
  const task = currentGuide({ mode: 'task', events, seq: 7, runtime: 'fake' })
  assert.equal(task.start, 1)
  assert.match(task.step(1).detail, /未记录/)
})
