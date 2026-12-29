import type { Jump } from './AtlasChart'
import { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  Boxes,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Radio,
  Server,
} from 'lucide-react'
import {
  fmt,
  displayKind,
  seconds,
  states,
  faultNames,
  type Config,
  type Entry,
  type Sample,
  type Fault,
} from './model'

export function Topology({
  recent,
  jump,
  released,
  windowRows,
  sample,
  config,
  focus,
  select,
}: {
  recent: Entry[]
  jump: (link: Jump) => void
  released: boolean
  windowRows: Track[]
  sample?: Sample
  config: Config
  focus: string
  select: (id: string) => void
}) {
  const [heat, toggleHeat] = useState(false)
  const showHeat = heat && windowRows.length > 0
  const [probe, inspect] = useState<number>()
  const reading = windowRows.find((item) => item.seq === probe) ?? windowRows.at(-1)
  const latest = (kind: string, rid?: string) =>
    recent.findLast(
      (e) =>
        displayKind(e) === kind &&
        (!rid || e.detail.replica_id === rid) &&
        Math.abs((sample?.elapsed_ms ?? 0) - e.at_ms) <= 1400,
    )
  const arrival = latest('arrival'),
    route = latest('route'),
    recovery = latest('recovery')
  const rows = sample?.replicas ?? []
  const ids = sample
    ? [...new Set(rows.map((r) => r.worker_id))]
    : Array.from({ length: Math.min(6, config.nodes) }, (_, i) => 'w' + (i + 1))
  const busy = rows.reduce((n, r) => n + Math.min(r.busy, r.capacity), 0),
    cap = rows.reduce((n, r) => n + r.capacity, 0)
  return (
    <section className="st-topology" data-heatmap={showHeat}>
      <div className="st-line">
        <h2>
          <Boxes />
          资源拓扑{' '}
          {windowRows.length > 0 && (
            <button aria-label="热力图" aria-pressed={showHeat} onClick={() => toggleHeat(!heat)}>
              热力图
            </button>
          )}
        </h2>
        {sample ? (
          <span>
            逻辑槽位 {busy} / {cap}　·　排队 {sample.waiting}　·　在途 {sample.inflight}
          </span>
        ) : (
          <span>配置预览 · 尚无运行读数</span>
        )}
      </div>
      {recent.length > 0 && (
        <div className="st-pulse" aria-label="最近事件">
          {[arrival, route, recovery].map((e, i) => {
            const id = e?.detail.request_id
            const replica =
              typeof e?.detail.replica_id === 'string' ? e.detail.replica_id : undefined
            return (
              <button
                key={i}
                disabled={!e}
                title={e ? '事件 #' + e.seq + ' · ' + seconds(e.at_ms) : '暂无近期记录'}
                onClick={() => {
                  if (replica) select(replica)
                  if (e && typeof id === 'string') jump({ request: id, seq: e.seq, replica })
                }}
              >
                {['到达', '选址', '恢复'][i]}{' '}
                <b key={e?.seq} data-flash={e?.kind}>
                  {e ? [id, replica].filter(Boolean).join(' · ') || '#' + e.seq : '—'}
                </b>
              </button>
            )
          })}
        </div>
      )}
      <div className="st-map" data-many={ids.length > 3}>
        {sample && !ids.length && <p>{released ? '本轮资源已回收' : '未收到副本读数'}</p>}
        {ids.map((worker, i) => {
          const replicas = rows.filter((r) => r.worker_id === worker)
          return (
            <article key={worker}>
              <div className="st-line">
                <strong>
                  <Server />
                  {worker}
                </strong>
                <small>{sample ? replicas.length + ' 副本' : '计划'}</small>
              </div>
              {!sample &&
                Array.from({ length: Math.min(3, config.replicas) }, (_, j) => (
                  <div key={j} className="st-ghost">
                    r{j * config.nodes + i + 1}
                    <span>{Number.isFinite(config.slots) ? config.slots : '—'} 槽</span>
                  </div>
                ))}
              {replicas.map((r) => (
                <button
                  type="button"
                  className="st-replica"
                  key={r.replica_id}
                  data-state={released && r.status === 'offline' ? 'released' : r.status}
                  data-impaired={r.faults.length > 0}
                  aria-pressed={focus === r.replica_id}
                  onClick={() => select(r.replica_id)}
                  title={
                    r.profile +
                    ' · ' +
                    r.completed +
                    ' 已完成 · ' +
                    r.queued +
                    ' 排队 · ' +
                    r.faults.map((f) => faultNames[f as Fault] ?? f).join(' / ')
                  }
                >
                  {(['route', 'recovery'] as const).map((k) => {
                    const e = latest(k, r.replica_id)
                    return e ? (
                      <i key={e.seq} aria-hidden="true" className="st-ping" data-flash={k} />
                    ) : null
                  })}
                  <span>
                    <b>{r.replica_id}</b>{' '}
                    {released && r.status === 'offline' ? '已回收' : (states[r.status] ?? r.status)}
                  </span>
                  <span
                    className="st-cells"
                    aria-label={'已用槽位 ' + Math.min(r.busy, r.capacity) + ' / ' + r.capacity}
                  >
                    {Array.from({ length: r.capacity }, (_, j) => (
                      <i
                        key={j}
                        data-level={j < r.busy ? (r.busy >= r.capacity ? 'high' : 'used') : 'free'}
                      />
                    ))}
                  </span>
                  <span>
                    {Math.min(r.busy, r.capacity)}/{r.capacity}
                    {r.queued > 0 && <em title="副本排队数量"> +{r.queued}</em>}
                  </span>
                </button>
              ))}
            </article>
          )
        })}
      </div>
      {windowRows.length > 0 && (
        <div className="st-heat" data-few={rows.length <= 4}>
          <div className="st-line">
            <small>槽位占用 · 最近 {windowRows.length} 条采样</small>
            <small>
              {windowRows[0].sample.elapsed_ms !== windowRows.at(-1)!.sample.elapsed_ms &&
                seconds(windowRows[0].sample.elapsed_ms) + ' — '}
              {seconds(windowRows.at(-1)!.sample.elapsed_ms)}
            </small>
          </div>
          {showHeat && reading && (
            <div className="st-probe">
              <strong>采样 {seconds(reading.sample.elapsed_ms)}</strong>
              <input
                type="range"
                aria-label="查看热图采样"
                min={0}
                max={windowRows.length - 1}
                value={windowRows.indexOf(reading)}
                onChange={(event) => inspect(windowRows[event.target.valueAsNumber].seq)}
              />
              <span>
                排队 {reading.sample.waiting} · 在途 {reading.sample.inflight}
              </span>
            </div>
          )}
          {rows.map((r) => {
            const point = reading?.sample.replicas.find(
              (item) => item.replica_id === r.replica_id && item.worker_id === r.worker_id,
            )
            return (
              <div key={r.replica_id} className="st-heat-row">
                {showHeat && (
                  <div className="st-reading">
                    <b>
                      {r.worker_id} / {r.replica_id}
                    </b>
                    {point ? (
                      <>
                        <span>
                          占用 {Math.min(point.busy, point.capacity)} / {point.capacity}
                        </span>
                        <span>排队 {point.queued}</span>
                        <span>完成 {point.completed}</span>
                        <span>
                          {states[point.status] ?? point.status}{' '}
                          {point.faults.map((f) => faultNames[f as Fault] ?? f).join(' / ')}
                        </span>
                      </>
                    ) : (
                      <span>无采样</span>
                    )}
                  </div>
                )}
                <div className="st-band">
                  <b>{r.replica_id}</b>
                  {windowRows.map(({ sample, seq }) => {
                    const at = sample.replicas.find(
                      (item) => item.replica_id === r.replica_id && item.worker_id === r.worker_id,
                    )
                    if (!at || !at.capacity) return <i key={seq} title="无采样" />
                    const percent = Math.min(100, Math.round((100 * at.busy) / at.capacity))
                    return (
                      <i
                        key={seq}
                        data-point={showHeat && reading?.seq === seq}
                        onPointerEnter={() => showHeat && inspect(seq)}
                        data-heat={
                          at.status !== 'ready'
                            ? at.status
                            : at.faults.length
                              ? 'fault'
                              : percent >= 100
                                ? 'full'
                                : percent > 50
                                  ? 'high'
                                  : percent
                                    ? 'low'
                                    : 'free'
                        }
                        title={
                          r.replica_id +
                          ' · ' +
                          seconds(sample.elapsed_ms) +
                          ' · 占用 ' +
                          percent +
                          '% · 排队 ' +
                          at.queued +
                          ' · ' +
                          (states[at.status] ?? at.status) +
                          (at.faults.length
                            ? ' · ' + at.faults.map((f) => faultNames[f as Fault] ?? f).join(' / ')
                            : '')
                        }
                      />
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}
      <div className="st-legend">
        <i />
        未占用
        <i />
        占用
        <i />
        满载
        <i />
        故障
        <i className="st-offline" />
        离线
        <i className="st-released" />
        已回收
        <i className="st-starting" />
        启动中<span>{released && '回收已核验 · '}逻辑资源 · 非 GPU 实测</span>
      </div>
    </section>
  )
}

export function MetricsStrip({ sample, stream }: { sample?: Sample; stream: boolean }) {
  const m = sample?.metrics
  return (
    <div className="st-metrics">
      {[
        ['吞吐 · req/s', fmt(m?.rps, 2)],
        ['达标 · req/s', fmt(m?.goodput, 2)],
        ['P95 端到端 · ms', fmt(m?.e2e_ms.p95)],
        [stream ? 'P95 首 Token · ms' : '首 Token · 非流式', stream ? fmt(m?.ttft_ms.p95) : '—'],
        ['SLA 达标率', m?.sla_rate == null ? '—' : fmt(m.sla_rate * 100) + '%'],
        ['成功 / 错误', m ? m.ok + ' / ' + m.errors : '—'],
      ].map(([key, value]) => (
        <div key={key}>
          <small>{key}</small>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  )
}

type Track = { seq: number; sample: Sample }
const lines = {
  rps: '吞吐 req/s',
  tokens: 'Token/s',
  queue: '入口排队 P95',
  ttft: '首 Token P95',
  latency: '端到端 P95',
}
type Metric = keyof typeof lines
function value(s: Sample, k: Metric) {
  const m = s.metrics
  return {
    rps: m.rps,
    tokens: m.tokens_s,
    latency: m.e2e_ms.p95,
    queue: m.queue_ms.p95,
    ttft: m.ttft_ms.p95,
  }[k]
}
function Graph({
  hover,
  onSeek,
  track,
  metric,
  end,
  selected,
  events,
}: {
  track: Track[]
  metric: Metric
  hover: (n?: number) => void
  onSeek?: (n: number) => void
  end: number
  selected: number
  events: Entry[]
}) {
  function nearest(el: SVGSVGElement, clientX: number) {
    const r = el.getBoundingClientRect()
    const stamp = ((clientX - r.left) / r.width) * end
    return track.reduce(
      (i, v, j) =>
        Math.abs(v.sample.elapsed_ms - stamp) < Math.abs(track[i].sample.elapsed_ms - stamp)
          ? j
          : i,
      0,
    )
  }
  const max = track.reduce((v, t) => Math.max(v, value(t.sample, metric) ?? 0), 0)
  const x = (at: number) => (at * 650) / end
  const points: string[] = []
  let last: number | undefined
  for (const { sample: s } of track) {
    const v = value(s, metric)
    if (v == null) {
      last = undefined
      continue
    }
    const y = 61 - (v * 55) / (max || 1)
    points.push((last == null ? 'M' : 'H') + x(s.elapsed_ms) + (last == null ? ' ' : 'V') + y)
    last = y
  }
  const current = track[selected]?.sample
  const reading = current ? value(current, metric) : null
  return (
    <div className={'st-graph st-' + metric}>
      <div>
        <small>{lines[metric]}</small>
        <b>{fmt(reading)}</b>
      </div>
      <svg
        viewBox="0 0 650 68"
        onPointerMove={(e) => hover(nearest(e.currentTarget, e.clientX))}
        onPointerLeave={() => hover(undefined)}
        onClick={(e) => onSeek?.(nearest(e.currentTarget, e.clientX))}
        preserveAspectRatio="none"
        role="img"
        aria-label={lines[metric] + ' 采样趋势'}
      >
        <path d="M0 6H650 M0 33H650 M0 61H650" stroke="#263548" fill="none" strokeDasharray="3 4" />
        {events.map((e) => (
          <path
            key={e.seq}
            stroke={
              e.kind === 'fault' ? '#f77b59' : displayKind(e) === 'heal' ? '#88b9ec' : '#55e5bd'
            }
            opacity=".6"
            d={'M' + x(e.at_ms) + ' 0V68'}
          />
        ))}
        <path
          d={points.join('')}
          stroke="currentColor"
          fill="none"
          strokeWidth="1.7"
          vectorEffect="non-scaling-stroke"
        />
        {current && <path stroke="#93a5bc" d={'M' + x(current.elapsed_ms) + ' 0V68'} />}
        {current && reading != null && (
          <circle
            cx={x(current.elapsed_ms)}
            cy={61 - (reading * 55) / (max || 1)}
            fill="currentColor"
            r="3.3"
          />
        )}
      </svg>
      <small>
        {max > 0 ? (
          <>
            <span>{fmt(max, 3)}</span>
            <span>0</span>
          </>
        ) : points.length ? (
          '全为 0'
        ) : (
          '缺测'
        )}
      </small>
    </div>
  )
}

export function Charts({
  stream,
  track,
  events,
  index,
  seek,
  replay,
}: {
  track: Track[]
  events: Entry[]
  index: number
  seek: (n: number) => void
  stream: boolean
  replay: boolean
}) {
  const [pointer, hover] = useState<number>()
  const point = pointer ?? index
  const [selection, choose] = useState<Metric>('latency')
  const metric = !stream && selection === 'ttft' ? 'latency' : selection
  const [playing, play] = useState(false),
    [speed, rate] = useState(1)
  const markers = useMemo(
    () => events.filter((e) => e.kind === 'fault' || e.kind === 'heal' || e.kind === 'recovery'),
    [events],
  )
  const last = track.length - 1
  const end = Math.max(0, track[last]?.sample.elapsed_ms ?? 0, markers.at(-1)?.at_ms ?? 0)
  useEffect(() => {
    if (!playing || !replay) return
    if (index >= last) {
      play(false)
      return
    }
    const t = setTimeout(() => seek(index + 1), 500 / speed)
    return () => clearTimeout(t)
  }, [index, last, playing, speed, replay, seek])
  const jump = (i: number) => {
    play(false)
    seek(i)
  }
  const toggle = () => {
    if (!playing && index === last) seek(0)
    play(!playing)
  }
  return (
    <section className="st-curves">
      <div className="st-line">
        <h2>
          <Activity />
          累计趋势{' '}
          {track[point] && (
            <small>
              · {pointer != null ? '指向' : '记录采样'} {seconds(track[point].sample.elapsed_ms)}
            </small>
          )}
        </h2>
        <select
          aria-label="趋势指标"
          value={metric}
          onChange={(e) => choose(e.target.value as Metric)}
        >
          {(Object.keys(lines) as Metric[])
            .filter((k) => k !== 'rps')
            .map((k) => (
              <option value={k} key={k} disabled={k === 'ttft' && !stream}>
                {lines[k]}
                {k !== 'tokens' ? ' · ms' : ''}
              </option>
            ))}
        </select>
      </div>
      {!track.length || !end ? (
        <div className="st-empty">
          <Radio />
          {track.length ? '当前只有一个采样时刻' : '等待实际采样'}
          <br />
          运行后显示吞吐量、延迟与故障时间标记
        </div>
      ) : (
        <>
          <Graph
            track={track}
            selected={point}
            hover={hover}
            onSeek={replay ? jump : undefined}
            end={end}
            metric="rps"
            events={markers}
          />
          <Graph
            track={track}
            selected={point}
            hover={hover}
            onSeek={replay ? jump : undefined}
            end={end}
            metric={metric}
            events={markers}
          />
          <div className="st-line st-axis">
            <small>0 s</small>
            <small>橙 注入　蓝 待核验　绿 恢复</small>
            <small>{seconds(end)}</small>
          </div>
          {markers.length > 0 && (
            <div className="st-markers" aria-label="故障恢复时间轴">
              {markers.map((e) => {
                const value = e.detail.recovery_ms ?? e.detail.duration_ms
                const at = track.findIndex((t) => t.seq >= e.seq)
                return (
                  <button
                    aria-label={'定位事件 ' + e.seq}
                    key={e.seq}
                    disabled={!replay || at < 0}
                    onClick={() => jump(at)}
                    title="定位事件后的第一条采样"
                    data-recovery={displayKind(e) === 'recovery'}
                    data-pending={displayKind(e) === 'heal'}
                  >
                    <b>{seconds(e.at_ms)}</b>
                    {displayKind(e) === 'heal' ? '已撤销，待核验' : states[e.kind]}{' '}
                    {e.detail.kind ? (faultNames[e.detail.kind as Fault] ?? '') : ''}{' '}
                    {String(e.detail.replica_id ?? e.detail.worker_id ?? '')}{' '}
                    {typeof value === 'number' ? fmt(value) + ' ms' : ''}
                  </button>
                )
              })}
            </div>
          )}
          <div className="st-transport">
            <button
              disabled={!replay || index <= 0}
              aria-label="上一帧"
              onClick={() => jump(index - 1)}
            >
              <ChevronLeft />
            </button>
            <button disabled={!replay || last < 1} onClick={toggle}>
              {playing ? <Pause /> : <Play />}
              {playing ? '暂停回放' : '回放'}
            </button>
            <button
              disabled={!replay || index >= last}
              aria-label="下一帧"
              onClick={() => jump(index + 1)}
            >
              <ChevronRight />
            </button>
            <input
              aria-label="采样位置"
              type="range"
              min={0}
              max={last}
              value={Math.max(0, index)}
              disabled={!replay}
              onChange={(e) => jump(Number(e.target.value))}
            />
            <span>{seconds(track[index]?.sample.elapsed_ms ?? 0)}</span>
            <select
              aria-label="回放帧率"
              disabled={!replay}
              value={speed}
              onChange={(e) => rate(Number(e.target.value))}
            >
              {[0.5, 1, 2, 4].map((n) => (
                <option key={n} value={n}>
                  {2 * n} 帧/s
                </option>
              ))}
            </select>
          </div>
        </>
      )}
    </section>
  )
}
