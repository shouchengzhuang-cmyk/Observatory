import { useMemo, useState } from 'react'
import Teach from '../learn/Teach'
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  GanttChart,
  GitCompareArrows,
  Server,
} from 'lucide-react'
import { eventName, fmt, label, numeric, pct, type Experiment, type Job, type Result } from './model'
import { Change, Pager } from './Shared'

const rowSize = 10
const slots = (a: number, b: number, end: number) => ({
  left: pct(a / end),
  width: pct(Math.max(0, b - a) / end),
})
function differs(a: Job, b?: Job) {
  return !!b && (a.nodes.join(',') !== b.nodes.join(',') || a.start !== b.start || a.end !== b.end)
}
type Band = NonNullable<Result['timeline']>[number]

function Resources({
  bands,
  time,
  end,
  seek,
}: {
  bands: Map<string, Band[]>
  time: number
  end: number
  seek: (n: number) => void
}) {
  const [page, go] = useState(0)
  const start = Math.min(page, Math.max(0, Math.ceil(bands.size / rowSize) - 1))
  return (
    <div className="orb-block">
      <div className="orb-title">
        <h2>
          <Server />
          节点资源时间线
        </h2>
        <small>深浅表示占用率 · 斜线表示无可用容量</small>
        <Pager page={start} go={go} name="资源" size={rowSize} total={bands.size} />
      </div>
      {!bands.size && <p>未提供节点占用分段。</p>}
      {Array.from(bands.entries())
        .slice(start * rowSize, (start + 1) * rowSize)
        .map(([name, rows]) => {
          const at = rows.find(
            (r) => r.start <= time && (time < r.end || (time === end && r.end === end)),
          )
          return (
            <div className="orb-track" key={name}>
              <span title={name}>{name}</span>
              <div className="orb-lane">
                {rows.map((r, i) => {
                  const title =
                    name +
                    ' · ' +
                    fmt(r.start) +
                    '–' +
                    fmt(r.end) +
                    ' s · ' +
                    r.used +
                    ' / ' +
                    r.capacity +
                    ' 卡'
                  return (
                    <button
                      key={i}
                      type="button"
                      aria-label={title}
                      title={title}
                      onClick={() => seek((r.start + r.end) / 2)}
                      data-off={!r.capacity}
                      style={{
                        ...slots(r.start, r.end, end),
                        opacity: r.capacity ? 0.15 + (0.85 * r.used) / r.capacity : 1,
                      }}
                    />
                  )
                })}
                <i style={{ left: pct(time / end) }} />
              </div>
              <small>{at ? at.used + ' / ' + at.capacity : '—'}</small>
            </div>
          )
        })}
    </div>
  )
}

function Explain({
  current,
  experiment,
  selected,
  events,
  peers,
  baseline,
  chooseTime,
}: {
  current: Result
  experiment: string
  selected: Job
  events: Result['trace']
  peers: Result[]
  baseline?: Job
  chooseTime: (t: number) => void
}) {
  const [page, go] = useState(0)
  return (
    <div className="orb-block">
      <div className="orb-title">
        <h2>
          <GitCompareArrows />
          任务决策 · {selected.id}
        </h2>
        <small>
          租户 {selected.tenant} · 需求 {selected.gpu_count} 卡 · 到达 {fmt(selected.arrival)} s
        </small>
      </div>
      {selected.score?.length && ['mini-binpack', 'mini-spread'].includes(current.policy) ? (
        <p>
          在合格节点中按评分元组升序选择 · {selected.score.map((n) => fmt(n, 5)).join(' / ')}。
          {current.policy === 'mini-binpack'
            ? '紧凑先比较稀缺卡惩罚，再优先使用放置后主导资源占比高的节点。'
            : '分散优先使用放置后主导资源占比低的节点。'}
        </p>
      ) : (
        selected.reason && <p>{selected.reason}</p>
      )}
      {!!selected.rejected && Object.keys(selected.rejected).length > 0 && (
        <details>
          <summary>被排除的节点与原因</summary>
          {Object.entries(selected.rejected).map(([worker, reason]) => (
            <p key={worker}>
              {worker} · {reason}
            </p>
          ))}
        </details>
      )}
      <div className="orb-table">
        <table>
          <thead>
            <tr>
              <th>策略</th>
              <th>放置节点</th>
              <th>开始 · s</th>
              <th>结束 · s</th>
              <th>等待 · s</th>
              <th>Δ 等待 · s</th>
              <th>JCT · s</th>
            </tr>
          </thead>
          <tbody>
            {peers.map((p) => {
              const job = p.jobs.find((j) => j.id === selected.id)
              if (!job) return null
              return (
                <tr key={p.policy} data-selected={selected === job}>
                  <th>{label(p.policy)}</th>
                  <td>{job.nodes.join(' / ') || '未放置'}</td>
                  <td>{fmt(job.start)}</td>
                  <td>{fmt(job.end)}</td>
                  <td>{fmt(job.wait)}</td>
                  <td>
                    <Change name="mean_wait" value={job.wait} base={baseline?.wait} />
                  </td>
                  <td>{fmt(job.jct)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="orb-title">
        <h3>事件与设备选择</h3>
        <Pager page={page} go={go} name="事件" size={8} total={events.length} />
      </div>
      <div className="orb-events">
        {events.slice(page * 8, page * 8 + 8).map((event, index) => (
          <div key={index}>
            <button type="button" onClick={() => chooseTime(event.time)}>
              {fmt(event.time)} s
            </button>
            <div>
              <b>{eventName(event.event)}</b> {event.nodes.join(' / ')}
              {event.gpu_device_ids?.length ? (
                <code> · {event.gpu_device_ids.join(', ')}</code>
              ) : null}
              {event.reason && <p>{event.reason}</p>}
              <Teach
                label="讲解此事件"
                source={{ mode: 'orbit', run: current, id: experiment, index: current.trace.indexOf(event) }}
              />
              {event.rejected &&
                Object.entries(event.rejected).map(([node, why]) => (
                  <p key={node} className="orb-warn">
                    {node} · {why}
                  </p>
                ))}
            </div>
          </div>
        ))}
        {events.length === 0 && <p>此任务没有可用事件。</p>}
      </div>
    </div>
  )
}

export default function Timeline({ current, run }: { current: Result; run: Experiment }) {
  const peers = run.result!.results.filter(
    (r) => r.seed === current.seed && r.scenario_digest === current.scenario_digest,
  )
  const baseline = peers.find((r) => r.policy === run.baseline)
  const byId = useMemo(() => new Map(baseline?.jobs.map((job) => [job.id, job])), [baseline])
  const { bands, end, times, events } = useMemo(() => {
    const groups = new Map<string, Band[]>()
    const clock = new Set<number>([0])
    for (const row of current.timeline ?? []) {
      if (!groups.has(row.node)) groups.set(row.node, [])
      groups.get(row.node)!.push(row)
      clock.add(row.end)
    }
    const rows = new Map<string, Result['trace']>()
    for (const e of current.trace) {
      clock.add(e.time)
      const key = e.job_id ?? ''
      if (!rows.has(key)) rows.set(key, [])
      rows.get(key)!.push(e)
    }
    const sorted = [...clock].sort((a, b) => a - b)
    return {
      bands: groups,
      end: sorted.at(-1) || 1,
      times: sorted,
      events: rows,
    }
  }, [current])
  const [page, go] = useState(0)
  const [query, filter] = useState('')
  const [different, limit] = useState(false)
  const jobs = useMemo(
    () =>
      current.jobs.filter((job) => {
        const match =
          !query ||
          [job.id, job.tenant, ...job.nodes].some((s) =>
            s.toLowerCase().includes(query.toLowerCase()),
          )
        return match && (!different || differs(job, byId.get(job.id)))
      }),
    [query, current, byId, different],
  )
  const [id, select] = useState(
    () => jobs.find((job) => differs(job, byId.get(job.id)))?.id ?? jobs[0]?.id,
  )
  const [cursor, seek] = useState<number>()
  const first = Math.min(page, Math.max(0, Math.ceil(jobs.length / rowSize) - 1))
  const visible = jobs.slice(first * rowSize, (first + 1) * rowSize)
  const selected = visible.find((job) => job.id === id) ?? visible[0]
  const time = Math.min(end, cursor ?? selected?.start ?? selected?.arrival ?? 0)
  const fleet = events.get('') ?? []
  return (
    <>
      <div className="orb-block">
        <div className="orb-title">
          <h2>
            <GanttChart />
            作业甘特图
          </h2>
          <small>
            {label(current.policy)} · 种子 {current.seed} · {jobs.length} 个作业
          </small>
          <Pager page={first} size={rowSize} total={jobs.length} go={go} name="作业" />
        </div>
        <div className="orb-row orb-filter">
          <input
            type="search"
            aria-label="定位作业"
            placeholder="查找作业、租户或节点"
            value={query}
            onChange={(e) => {
              filter(e.target.value)
              go(0)
            }}
          />
          <label>
            <input
              type="checkbox"
              disabled={!baseline || current === baseline}
              checked={different}
              onChange={(e) => {
                limit(e.target.checked)
                go(0)
              }}
            />
            仅显示与基线不同的作业
          </label>
          <small>虚线为首次排队，实色为执行或持卡，橙色标记差异。</small>
        </div>
        <div className="orb-track orb-ticks">
          <small>作业</small>
          <div>
            {[0, 0.25, 0.5, 0.75, 1].map((k) => (
              <small key={k}>{fmt(end * k, 2)}</small>
            ))}
          </div>
          <small>等待 · s</small>
        </div>
        {visible.map((job) => {
          const spans = job.segments?.length
            ? job.segments
            : numeric(job.start) && numeric(job.end)
              ? [
                  {
                    start: job.start,
                    end: job.end,
                    node: job.nodes.join(' / '),
                    gpu_count: job.gpu_count,
                  },
                ]
              : []
          return (
            <button
              className="orb-track"
              type="button"
              key={job.id}
              data-diff={differs(job, byId.get(job.id))}
              title={job.id + ' · ' + (job.nodes.join(' / ') || '未放置')}
              aria-label={'查看作业 ' + job.id}
              aria-pressed={job === selected}
              onClick={() => {
                select(job.id)
                seek(job.start ?? job.arrival)
              }}
            >
              <span>{job.id}</span>
              <span className="orb-lane">
                {numeric(job.start) && job.start > job.arrival && (
                  <span className="orb-wait" style={slots(job.arrival, job.start, end)} />
                )}
                {spans.map((span, i) => (
                  <span
                    key={i}
                    className="orb-job"
                    style={slots(span.start, span.end, end)}
                    title={
                      span.node +
                      ' · ' +
                      span.gpu_count +
                      ' 卡 · ' +
                      fmt(span.start) +
                      '–' +
                      fmt(span.end) +
                      ' s'
                    }
                  />
                ))}
                <i style={{ left: pct(time / end) }} />
              </span>
              <small>{fmt(job.wait)}</small>
            </button>
          )
        })}
        {visible.length === 0 && <p>未找到匹配的作业。</p>}
        <div className="orb-row orb-clock">
          <Clock />
          <b>{fmt(time)} s</b>
          <button
            type="button"
            aria-label="上一事件"
            disabled={time <= 0}
            onClick={() => seek(times.findLast((t) => t < time) ?? 0)}
          >
            <ChevronLeft />
          </button>
          <input
            type="range"
            step="any"
            aria-label="仿真时间游标"
            min={0}
            max={end}
            value={time}
            onChange={(e) => seek(+e.target.value)}
          />
          <button
            type="button"
            aria-label="下一事件"
            disabled={time >= end}
            onClick={() => seek(times.find((t) => t > time) ?? end)}
          >
            <ChevronRight />
          </button>
        </div>
      </div>
      <Resources bands={bands} time={time} end={end} seek={seek} />
      {!!fleet.length && (
        <details className="orb-block">
          <summary>集群事件 · {fleet.length}</summary>
          <div className="orb-events">
            {fleet.map((event, i) => (
              <div key={i}>
                <button type="button" onClick={() => seek(event.time)}>
                  {fmt(event.time)} s
                </button>
                <span>
                  {eventName(event.event)} · {event.nodes.join(' / ')} {event.reason}
                  <Teach
                    label="讲解此事件"
                    source={{ mode: 'orbit', run: current, id: run.id, index: current.trace.indexOf(event) }}
                  />
                </span>
              </div>
            ))}
          </div>
        </details>
      )}
      {selected && (
        <Explain
          key={selected.id}
          current={current}
          experiment={run.id}
          selected={selected}
          peers={peers}
          baseline={byId.get(selected.id)}
          events={events.get(selected.id) ?? []}
          chooseTime={seek}
        />
      )}
    </>
  )
}
