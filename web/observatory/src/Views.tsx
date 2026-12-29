import Fragment from './Fragment'
import Dispatch from './Dispatch'
import { useMemo, useState } from 'react'
import {
  ArrowRightLeft,
  ChevronDown,
  Cpu,
  Crosshair,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  RotateCcw,
  Server,
  ListFilter,
  Repeat2,
  Activity,
  Hourglass,
} from 'lucide-react'
import {
  at,
  decisions,
  divergence,
  experimentTime,
  explain,
  frames,
  jobColor,
  jobSpan,
  labels,
  nodeName,
  num,
  policies,
  reason,
} from './model'
import type { Frame } from './model'
import type { Policy, Run, Tick, Job } from './types'
import type { CSSProperties } from 'react'

type ViewProps = {
  run: Run
  pair: Policy[]
  t: number
  job: number
  seek: (t: number, job?: number) => void
  choose: (p: Policy, i: number) => void
  playing: boolean
  loop: boolean
  setLoop: (b: boolean) => void
  toggle: () => void
  step: (d: number) => void
  speed: number
  setSpeed: (n: number) => void
}
const color = (id: number) => ({ '--job': jobColor(id) }) as CSSProperties
const badge = (id: number) => (
  <span className="jobid" style={color(id)}>
    J{id}
  </span>
)
const desc = { binpack: '紧凑放置', spread: '分散放置', fit: '可放置性感知' }
function Board({
  v,
  p,
  i,
  frame,
  acc,
}: {
  v: ViewProps
  p: Policy
  i: number
  frame?: Frame
  acc: Frame[]
}) {
  const { seek, run, t, job } = v
  const s = run.results[p].summary
  const c = run.input.cluster
  const cap = c.worker_count * c.gpus_per_worker
  const used = cap - (frame?.free.reduce((a, b) => a + b, 0) ?? 0)
  const jobs = run.input.jobs
  const allocation = useMemo(
    () => new Map(jobs.map((j) => [j.id, jobSpan(run.results[p], j.id).place?.time ?? 0])),
    [jobs, p, run],
  )
  const freeTotal = cap - used
  const queueHead = frame?.queue[0]
  const ratio = (id: number) =>
    Math.max(
      0,
      Math.min(1, (t - allocation.get(id)!) / jobs.find((j) => j.id === id)!.duration_seconds),
    )
  const diagram = c.worker_count <= 2 && c.gpus_per_worker <= 4 && job <= 999
  const integral = acc.reduce((v, f) => v + Math.max(0, Math.min(f.until, t) - f.time) * f.frag, 0)
  return (
    <section className={'board board' + i}>
      <div className="panelhead">
        <span className="side">{i ? 'B' : 'A'}</span>
        <label className="pname">
          {labels[p]} <ChevronDown size={14} />
          <select
            aria-label={'策略' + (i ? 'B' : 'A')}
            value={p}
            onChange={(e) => v.choose(e.target.value as Policy, i)}
          >
            {policies.map((k) => (
              <option key={k} value={k}>
                {labels[k]}
              </option>
            ))}
          </select>
        </label>
        <span className="muted desc">{desc[p]}</span>
        <span className="spacer" />
        {frame && (
          <span className="gcount">
            <Cpu size={14} />
            <b>{used}</b> / {cap} GPU
          </span>
        )}
      </div>
      {frame && (
        <>
          <div className={diagram ? 'racks with-dispatch' : 'racks'}>
            {diagram && (
              <Dispatch
                frame={frame}
                job={jobs.find((j) => j.id === job)!}
                start={allocation.get(job)!}
                time={t}
              />
            )}
            {frame.nodes.map((row, n) => {
              const shortage = frame.queue.length > 0 && cap - used < frame.queue[0].gpu_count
              const isFrag = frame.queue.length > 0 && frame.free[n] < frame.queue[0].gpu_count
              return (
                <div key={n} className="rack">
                  <div className="node">
                    <Server size={15} />
                    {nodeName(n)}
                  </div>
                  <div
                    className={'slots ' + (row.length > 8 ? 'compact' : '')}
                    style={{
                      gridTemplateColumns: 'repeat(' + Math.min(row.length, 8) + ', minmax(0,1fr))',
                    }}
                  >
                    {row.map((id, k) =>
                      id !== null ? (
                        <button
                          key={k + ':' + id}
                          data-job={id}
                          style={color(id)}
                          className={'slot busy ' + (job === id ? 'selected' : '')}
                          onClick={() => seek(t, id)}
                          title={
                            nodeName(n) +
                            ' · 槽 ' +
                            (k + 1) +
                            ' · J' +
                            id +
                            ' · 任务进度 ' +
                            Math.floor(ratio(id) * 100) +
                            '%'
                          }
                        >
                          <span className="chip-id">J{id}</span>
                          {row.length <= 4 && (
                            <span
                              className="chip-pct"
                              data-pct={Math.floor(ratio(id) * 100) + '%'}
                            />
                          )}
                          <span className="microgrid">
                            <span style={{ transform: 'scaleX(' + ratio(id) + ')' }} />
                          </span>
                        </button>
                      ) : (
                        <span
                          key={k}
                          className={'slot ' + (isFrag ? 'frag' : '')}
                          title={isFrag ? '不足队首需求，计入碎片积分' : '空闲卡槽'}
                        >
                          {row.length > 6 ? '·' : isFrag ? (shortage ? '不足' : '碎片') : '空闲'}
                        </span>
                      ),
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          <div className="queue">
            <span>等待队列</span>
            {frame.queue.length ? (
              frame.queue.map((j) => (
                <button key={j.id} onClick={() => seek(t, j.id)}>
                  {badge(j.id)} {j.gpu_count} 卡 · {(t - j.arrival_time).toFixed(1)}s
                </button>
              ))
            ) : (
              <span className="muted">空</span>
            )}
            <span className="spacer" />
            <span className={frame.frag ? 'amber' : 'muted'}>空闲 {cap - used} 卡</span>
          </div>
          <div className={'eventstrip ' + (frame.frag ? 'blocked' : '')} key={frame.time}>
            {queueHead ? <Hourglass /> : <Activity />}
            <strong>{frame.time}s</strong>
            <span>
              {queueHead
                ? 'J' +
                  queueHead.id +
                  (freeTotal < queueHead.gpu_count
                    ? ' · 容量不足'
                    : Math.max(...frame.free) < queueHead.gpu_count
                      ? ' · 分散阻塞'
                      : ' · 等待资源')
                : used
                  ? '执行中 · ' +
                    new Set(frame.nodes.flat().filter((x) => x !== null)).size +
                    ' 个任务'
                  : t < jobs[0].arrival_time
                    ? '等待到达'
                    : frame.until > t
                      ? '等待下一批'
                      : '已完成'}
            </span>
            <div className="spacer" />
            <span className="integral" title="从起点累计到当前游标的碎片卡秒，下方为全程统计">
              截至此刻 <b>{integral.toFixed(1)}</b> 卡·s
            </span>
          </div>
        </>
      )}
      {frame && (
        <div className="pressure">
          {frame.nodes.map((row, n) => {
            const active = jobs.filter((j) => row.includes(j.id))
            const cpu =
              active.reduce((sum, j) => sum + j.cpu_millicores, 0) / c.worker_cpu_millicores
            const ram = active.reduce((sum, j) => sum + j.memory_mb, 0) / c.worker_memory_mb
            return (
              <div key={n}>
                <small>{nodeName(n)}</small>
                {[cpu, ram].map((v, k) => (
                  <span key={k}>
                    {k ? '内存' : 'CPU'} <meter min="0" max="1" value={v} />
                    {Math.round(v * 100)}%
                  </span>
                ))}
              </div>
            )
          })}
        </div>
      )}
      <div className="stats" aria-label="完整运行统计">
        {[
          ['平均等待', s.average_queue_latency_seconds, 's'],
          ['碎片卡秒', s.fragmented_gpu_seconds, '卡·s'],
          ['总工期', s.makespan_seconds, 's'],
          ['利用率', s.utilization_percent, '%'],
        ].map(([k, val, u], idx) => (
          <div
            key={k}
            title={
              [
                '全部任务首次分配前的平均等待',
                '各时段无法满足最高优先队首单机卡数的空闲卡数 × 区间长度',
                '从首个任务到达至最后任务完成',
                '忙碌卡秒 ÷ 总容量卡秒，模拟值',
              ][idx]
            }
          >
            <span>{k}</span>
            <strong className={idx === 1 && val ? 'amber' : ''}>
              {num(+val)} <small>{u}</small>
            </strong>
          </div>
        ))}
      </div>
    </section>
  )
}
function Decision({ e, j, p, index }: { e: Tick; j: Job; p: Policy; index: number }) {
  const failed = e.kind === 'wait'
  return (
    <div className={'decision d' + index + (failed ? ' waiting' : '')}>
      <div className="row">
        <span className="side">{index ? 'B' : 'A'}</span>
        <b>{labels[p]}</b>
        <span className="spacer" />
        <small> · {e.time}s</small>
        <span className="status">{failed ? '等待' : '已分配'}</span>
      </div>
      <div className="explain">{explain(e, j)}</div>
      <div className="candidates">
        {e.candidates.map((c) => (
          <div
            key={c.node}
            className={'candidate ' + (e.node === c.node ? 'picked' : '')}
            title={c.score ? '完整排序键 [' + c.score.join(', ') + ']' : reason[c.reason ?? '']}
          >
            <span>{nodeName(c.node)}</span>
            <span>余 {c.free} 卡</span>
            <span>
              {c.reason ? reason[c.reason] : c.score ? '评分 ' + num(c.score[0]) : '可用'}
            </span>
            {c.node === e.node && <span className="hit">✓</span>}
          </div>
        ))}
      </div>
    </div>
  )
}
function Inspector({ v }: { v: ViewProps }) {
  const { run, job, t, seek, pair } = v
  const j = run.input.jobs.find((x) => x.id === job)!
  const lists = useMemo(
    () => pair.map((p) => decisions(run.results[p]).filter((e) => e.job === job)),
    [pair, run, job],
  )
  const [tab, setTab] = useState(false)
  const waits = lists
    .map((xs) => xs.find((x) => x.kind === 'place')?.time)
    .map((time) => (time === undefined ? null : time - j.arrival_time))
  const moments = [...new Set(lists.flat().map((e) => e.time))].sort((a, b) => a - b)
  return (
    <aside className="inspector panel">
      <div className="tabs">
        <button className={!tab ? 'on' : ''} onClick={() => setTab(false)}>
          <Crosshair />
          决策检查器
        </button>
        <button className={tab ? 'on' : ''} onClick={() => setTab(true)}>
          <ListFilter />
          指标对照
        </button>
      </div>
      {tab ? (
        <div className="compare">
          <h4>全部策略 · 完整运行</h4>
          <div className="table">
            <div>
              <b>指标</b>
              {policies.map((p) => (
                <b key={p}>{labels[p]}</b>
              ))}
            </div>
            {(
              [
                ['平均等待 s', 'average_queue_latency_seconds'],
                ['P95 等待 s', 'p95_queue_latency_seconds'],
                ['碎片卡秒', 'fragmented_gpu_seconds'],
                ['受阻任务¹', 'fragmentation_events'],
                ['工期 s', 'makespan_seconds'],
                ['利用率 %', 'utilization_percent'],
                ['峰值节点', 'peak_active_workers'],
              ] as const
            ).map(([key, k]) => (
              <div key={k}>
                <span>{key}</span>
                {policies.map((p) => (
                  <span key={p}>{num(run.results[p].summary[k])}</span>
                ))}
              </div>
            ))}
          </div>
          <p>
            ¹ 空闲总量足够但单机不足的去重任务数。碎片卡秒按队首需求积分，容量短缺时也可能累积。
          </p>
          <Fragment run={run} />
          <h4>Fit · 需求假设</h4>
          <p>
            {run.input.fit_weights
              ? '自定义权重 ' + run.input.fit_weights.join(' / ')
              : run.input.fit_target
                ? '重点预留 ' + run.input.fit_target + ' 卡需求'
                : '1 到 ' + run.input.cluster.gpus_per_worker + ' 卡等概率'}
            。先满足硬约束，再最小化预期可放置份数损失。可在编辑场景中更换先验。
          </p>
          <h4>复现信息</h4>
          <p>
            {run.engine}
            <br />
            输入 SHA-256 · {run.input_digest.slice(0, 16)}
            <br />
            同构仿真 · 无抢占 · 非实机遥测
          </p>
        </div>
      ) : (
        <>
          <div className="jobinfo">
            <label>
              {badge(job)}
              <strong>任务 {String(job).padStart(2, '0')}</strong>
              <ChevronDown size={14} />
              <select
                value={job}
                aria-label="选中任务"
                onChange={(e) => {
                  const x = run.input.jobs.find((j) => j.id === +e.target.value)!
                  seek(x.arrival_time, x.id)
                }}
              >
                {run.input.jobs.map((x) => (
                  <option key={x.id} value={x.id}>
                    J{x.id} · {x.gpu_count} GPU
                  </option>
                ))}
              </select>
            </label>
            <span className="spacer" />
            <b>{j.gpu_count} GPU</b>
          </div>
          <div className="jobmeta">
            到达 {j.arrival_time}s　时长 {j.duration_seconds}s　优先级 {j.priority}
            <br />
            CPU {j.cpu_millicores}m　内存 {j.memory_mb} MB
          </div>
          <div className="inspectbody">
            {waits.every((x) => x !== null) && (
              <div className="waitcompare">
                <span>全程等待</span>
                <span>
                  A <b>{waits[0]}s</b>
                </span>
                <span>
                  B <b>{waits[1]}s</b>
                </span>
              </div>
            )}
            {pair.map((p, i) => {
              const e = lists[i].filter((x) => x.time <= t).at(-1)
              return e ? (
                <Decision key={p} e={e} p={p} index={i} j={j} />
              ) : (
                <p key={p}>
                  {labels[p]} · {t < j.arrival_time ? '尚未到达' : '暂无调度尝试'}
                </p>
              )
            })}
            {moments.length > 0 && (
              <div className="attempts">
                尝试时刻{' '}
                {moments.map((x) => (
                  <button
                    key={x}
                    onClick={() => seek(x)}
                    className={x === moments.filter((m) => m <= t).at(-1) ? 'current' : ''}
                  >
                    {x}s
                  </button>
                ))}
              </div>
            )}
            <details>
              <summary>如何读取评分？</summary>
              <p>
                显示分配后的第一排序项，越小越优。Binpack 取负主导资源占比，Spread 取正占比，Fit
                取预期损失。相同则依次比较后续项，最后按节点编号。此处保留游标前最近一次决策。
              </p>
              {lists.map((xs, i) => {
                const e = xs.filter((x) => x.time <= t).at(-1)
                return e?.candidates.map(
                  (c) =>
                    c.score && (
                      <p key={i + '-' + c.node}>
                        {labels[pair[i]]} · {nodeName(c.node)}
                        <br />[{c.score.map(num).join(', ')}]
                      </p>
                    ),
                )
              })}
            </details>
          </div>
        </>
      )}
    </aside>
  )
}
function Gantt({ v, end, groups }: { v: ViewProps; end: number; groups: Frame[][] }) {
  const { t, run, job, pair, seek } = v
  const [zoom, setZoom] = useState(1)
  const [solo, setSolo] = useState(false)
  const span = Math.max(1, end / zoom)
  const left = Math.min(end - span, Math.floor(t / (span * 0.75)) * span * 0.75)
  const width = (a: number) => (100 * a) / span + '%'
  const pct = (a: number) => width(a - left)
  const spans = useMemo(
    () =>
      pair.map((p) => new Map(run.input.jobs.map((j) => [j.id, jobSpan(run.results[p], j.id)]))),
    [run, pair],
  )
  const tickCount = zoom === 1 && end <= 12 ? end : Math.min(8, Math.ceil(span))
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) =>
    Number((left + (i * span) / tickCount).toFixed(2)),
  )
  const locate = (e: React.MouseEvent<HTMLElement>, id?: number) => {
    const rect = e.currentTarget.getBoundingClientRect()
    seek(Math.max(0, Math.min(end, left + ((e.clientX - rect.left) / rect.width) * span)), id)
  }
  return (
    <div className="gantt" data-count={solo ? 1 : run.input.jobs.length}>
      <div className="ruler">
        <span className="zoomTools">
          <button title="甘特图缩放 · 循环切换" onClick={() => setZoom(zoom === 8 ? 1 : zoom * 2)}>
            {zoom}×
          </button>
          <button
            title="仅显示所选任务的双策略轨迹"
            aria-pressed={solo}
            onClick={() => setSolo(!solo)}
          >
            {solo ? '全部任务' : '聚焦 J' + job}
          </button>
        </span>
        <div onClick={(e) => locate(e)}>
          {ticks.map((x) => (
            <i key={x} style={{ left: pct(x) }}>
              {x}
            </i>
          ))}
          <b style={{ left: pct(t) }} />
        </div>
      </div>
      <div className="tracks">
        {pair.map((p, i) => (
          <div className="group" key={p}>
            <div className="groupname">
              <span className="side">{i ? 'B' : 'A'}</span>
              {labels[p]}
            </div>
            <div className="rows">
              {run.input.jobs
                .filter((j) => !solo || job === j.id)
                .map((j) => {
                  const { place, end: done } = spans[i].get(j.id)!
                  if (!place || !done) return null
                  const wait = place.time - j.arrival_time
                  return (
                    <div
                      key={j.id}
                      data-job={j.id}
                      className={'track ' + (j.id === job ? 'focus' : '')}
                      style={color(j.id)}
                    >
                      <button
                        onClick={() => seek(j.arrival_time, j.id)}
                        title={'定位 J' + j.id + ' 到达'}
                      >
                        J{j.id}
                      </button>
                      <div className="lane" onClick={(e) => locate(e, j.id)}>
                        {wait > 0 && (
                          <span
                            className="waitbar"
                            style={{ left: pct(j.arrival_time), width: width(wait) }}
                            title={'等待 ' + wait + 's'}
                          >
                            <i
                              className="barfill"
                              style={{
                                transform:
                                  'scaleX(' +
                                  Math.max(0, Math.min(1, (t - j.arrival_time) / wait)) +
                                  ')',
                              }}
                            />
                            {wait / end > 0.14 ? '等待 ' + wait + 's' : ''}
                          </span>
                        )}
                        <span
                          className="bar"
                          title={
                            'J' +
                            j.id +
                            ' · ' +
                            nodeName(place.node!) +
                            ' · ' +
                            place.time +
                            '–' +
                            done.time +
                            's'
                          }
                          style={{ left: pct(place.time), width: width(done.time - place.time) }}
                        >
                          <i
                            className="barfill"
                            style={{
                              transform:
                                'scaleX(' +
                                Math.max(
                                  0,
                                  Math.min(1, (t - place.time) / (done.time - place.time)),
                                ) +
                                ')',
                            }}
                          />
                          {(done.time - place.time) / span > 0.08 ? nodeName(place.node!) : ''}
                        </span>
                      </div>
                    </div>
                  )
                })}
              <div className="profile" title="空闲卡数 · 琥珀色部分计入碎片卡秒">
                <small>空闲分布</small>
                <svg
                  preserveAspectRatio="none"
                  viewBox={
                    left +
                    ' 0 ' +
                    span +
                    ' ' +
                    run.input.cluster.worker_count * run.input.cluster.gpus_per_worker
                  }
                >
                  {groups[i].map((f) => {
                    const free = f.free.reduce((a, b) => a + b, 0),
                      cap = run.input.cluster.worker_count * run.input.cluster.gpus_per_worker
                    return (
                      <g key={f.time} onClick={() => seek(f.time, f.queue[0]?.id)}>
                        <title>
                          {f.time}–{f.until}s · 空闲 {free} 卡 · 计入碎片 {f.frag} 卡
                        </title>
                        <rect
                          x={f.time}
                          y={cap - free}
                          width={f.until - f.time}
                          height={free}
                          fill="#384b64"
                        />
                        <rect
                          x={f.time}
                          y={cap - f.frag}
                          width={f.until - f.time}
                          height={f.frag}
                          fill="#b9884c"
                        />
                      </g>
                    )
                  })}
                </svg>
              </div>
              <div className="frags">
                {groups[i].map(
                  (f) =>
                    f.frag > 0 && (
                      <button
                        key={f.time}
                        style={{ left: pct(f.time), width: width(f.until - f.time) }}
                        title={f.frag + ' 卡 × ' + (f.until - f.time) + 's'}
                        onClick={() => seek(f.time, f.queue[0].id)}
                      />
                    ),
                )}
              </div>
            </div>
          </div>
        ))}
        <div className="gridlines">
          {ticks.map((x) => (
            <i key={x} style={{ left: pct(x) }} />
          ))}
          <b style={{ left: pct(t) }} />
        </div>
      </div>
    </div>
  )
}
export function Workspace(v: ViewProps) {
  const { pair, t, run, seek, step, toggle, speed, setSpeed, playing } = v
  const { end } = useMemo(() => experimentTime(run, pair), [run, pair])
  const groups = useMemo(() => pair.map((p) => frames(run.input, run.results[p])), [run, pair])
  const diff = useMemo(() => divergence(run.results[pair[0]], run.results[pair[1]]), [run, pair])
  const has =
    pair.every((p) => run.results[p].trace_available && run.results[p].events.length > 0) && end > 0
  return (
    <div
      className="workspace"
      onPointerOver={(e) => {
        const root = e.currentTarget
        const id = (e.target as HTMLElement).closest('[data-job]')?.getAttribute('data-job') ?? ''
        if (root.dataset.hover === id) return
        root.dataset.hover = id
        root.querySelectorAll('.linked').forEach((el) => el.classList.remove('linked'))
        if (id)
          root
            .querySelectorAll('[data-job="' + id + '"]')
            .forEach((el) => el.classList.add('linked'))
      }}
      onPointerLeave={(e) => {
        e.currentTarget.dataset.hover = ''
        e.currentTarget.querySelectorAll('.linked').forEach((el) => el.classList.remove('linked'))
      }}
    >
      <main>
        <div className="boards panel">
          {pair.map((p, i) => (
            <Board
              key={p}
              v={v}
              p={p}
              i={i}
              acc={groups[i]}
              frame={has ? at(groups[i], t) : undefined}
            />
          ))}
        </div>
        {has ? (
          <div className="timeline panel">
            <div className="transport">
              <button title="回到起点" aria-label="回到起点" onClick={() => seek(0)}>
                <RotateCcw />
              </button>
              <button aria-label="上一时刻" title="上一时刻 ←" onClick={() => step(-1)}>
                <SkipBack />
              </button>
              <button
                className="play"
                aria-label={playing ? '暂停' : '播放'}
                title="播放 / 暂停 · 空格"
                onClick={toggle}
              >
                {playing ? <Pause /> : <Play />}
              </button>
              <button aria-label="下一时刻" title="下一时刻 →" onClick={() => step(1)}>
                <SkipForward />
              </button>
              <button
                aria-label="循环播放"
                title="循环播放"
                aria-pressed={v.loop}
                className="loop"
                onClick={() => v.setLoop(!v.loop)}
              >
                <Repeat2 />
              </button>
              <select
                aria-label="播放速度"
                value={speed}
                onChange={(e) => setSpeed(+e.target.value)}
              >
                {[0.25, 0.5, 1, 2, 4, 10, 100, 1000].map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
              </select>
              <time>
                {t.toFixed(2)}
                <small> / {end}s</small>
              </time>
              <input
                aria-label="时间游标"
                type="range"
                min={0}
                max={end}
                step="any"
                value={t}
                onChange={(e) => seek(+e.target.value)}
              />
              <button
                className="diverge"
                disabled={!diff}
                onClick={() => diff && seek(diff.time, diff.job)}
                title="定位两种策略首次选择不同节点或动作的时刻"
              >
                <ArrowRightLeft />
                {diff ? '首次分歧 · ' + diff.time + 's' : '决策一致'}
              </button>
            </div>
            <Gantt v={v} end={end} groups={groups} />
          </div>
        ) : (
          <div className="panel blank">汇总模式 · 缺少逐步轨迹，重新运行以恢复回放。</div>
        )}
      </main>
      <Inspector v={v} />
    </div>
  )
}
