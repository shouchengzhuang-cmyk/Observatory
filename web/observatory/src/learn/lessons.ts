import type { Run, Policy } from '../types.ts'
import type { Entry } from '../storm/model.ts'
import type { Action, Rating, Result } from '../orbit/model.ts'
import type { Records, Timeline } from '../LiveTasks.tsx'
import type { Data as Recovery } from '../LiveRecovery.tsx'
import type { Guide } from './guide.ts'
import {
  decisionGuide,
  gatewayGuide,
  recoveryGuide,
  stormGuide,
  taskGuide,
  type GatewayRow,
} from './live.ts'
import { orbitGuide, controlGuide, ratingGuide } from './orbit.ts'
import { labGuide, miniGuide } from './placement.ts'
import { lab, orbit, storm } from './records.ts'

// Keep commands, sessions, credentials and fetch callbacks out of the teaching UI.
export type Evidence =
  | { mode: 'lab'; run: Run; pair: Policy[]; time: number; job: number }
  | { mode: 'orbit'; run: Result; id: string; index: number }
  | { mode: 'control'; actions: Action[]; id: string; index: number }
  | { mode: 'rating'; rating: Rating; id: string }
  | { mode: 'storm'; events: Entry[]; seq: number }
  | { mode: 'decision'; item: Records['items'][number]; partial: boolean }
  | { mode: 'task'; events: Timeline['events']; seq: number; runtime: string }
  | { mode: 'recovery'; data: Recovery; index: number }
  | { mode: 'gateway'; rows: GatewayRow[]; index: number }

export function currentGuide(input: Evidence): Guide {
  switch (input.mode) {
    case 'lab':
      return labGuide(input.run, input.pair, '当前实验', input.time, input.job)
    case 'orbit':
      return orbitGuide(input.run, '当前实验 ' + input.id, input.index)
    case 'control':
      return controlGuide(input.actions, '当前实验 ' + input.id, input.index)
    case 'rating':
      return ratingGuide(input.rating, input.id)
    case 'decision':
      return decisionGuide(input.item, input.partial)
    case 'recovery':
      return recoveryGuide(input.data, input.index)
    case 'gateway':
      return gatewayGuide(input.rows, input.index)
    case 'task':
      return taskGuide(
        input.events,
        input.events.findIndex((e) => e.sequence === input.seq),
        input.runtime,
      )
    case 'storm':
      return stormGuide(
        input.events,
        '进入教学时的可见事件。按序号正序回看，采样及已筛除的事件不在此列。',
        input.events.findIndex((e) => e.seq === input.seq),
      )
  }
}

export function samples(packed = false): Record<string, Guide> {
  const path = packed ? '本包 证据/technical-experiment.json' : 'docs/data/technical-experiment.json'
  const published = 'ORBIT 0.5.0 课堂包 · ' + path + ' · 实验 ' + orbit.id
  // Generated empty rejection maps are inferred as unions with optional undefined keys.
  const traces = orbit.result.results as unknown as Parameters<typeof orbitGuide>[0][]
  const [a, b] = traces.map((r) => orbitGuide(r, published))
  a.other = b
  return {
    start: labGuide(lab[0] as Run, ['binpack', 'spread'], '整机保留'),
    reverse: labGuide(lab[1] as Run, ['binpack', 'spread'], '双任务并行'),
    mini: miniGuide(),
    orbit: a,
    control: controlGuide(orbit.actions as Action[], published),
    storm: stormGuide(
      storm,
      'Mini 0.9.0 · docs/storm-evidence/precise/native/04-spread-1ecd51c88ed34d468e15e7cb01b42f88.zip · 已核验的事件摘录，按原序号保留基线、注入、一次选路、恢复和清理。',
    ),
  }
}
