import { useRef, useState } from 'react'
import { fmt, type Entry, type Snapshot } from './model'
type Atlas = NonNullable<Snapshot['atlas']>
const ms = (n: number | null) => (n == null ? '—' : fmt(n, 6) + ' ms')
export type Jump = { request: string; seq: number; replica?: string }
export default function AtlasChart({
  atlas,
  events,
  jump,
}: {
  atlas: Atlas
  events: Entry[]
  jump: (target: Jump) => void
}) {
  const [zoom, setZoom] = useState(true),
    [row, select] = useState(0)
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const job = atlas.jobs[row]
  if (!job) return <p>没有可用的转换作业。</p>
  const start = Math.min(0, ...atlas.jobs.map((j) => j.arrival_ms))
  const full = atlas.jobs.reduce((t, j) => Math.max(t, j.arrival_ms, j.end_ms ?? 0), start)
  const latest = Math.max(...atlas.jobs.map((j) => j.arrival_ms))
  const cap = latest > start ? latest + (latest - start) * 0.025 : full
  const stop = zoom ? Math.min(cap, full) : full
  const x = (n: number) =>
    (500 * (Math.max(start, Math.min(stop, n)) - start)) / (stop - start || 1)
  const waiting = job.start_ms == null ? null : job.start_ms - job.arrival_ms
  const request = events.find((e) => e.kind === 'request' && e.detail.job_id === job.job_id)
  const witness =
    request ??
    events.findLast(
      (e) => e.detail.job_id === job.job_id && typeof e.detail.request_id === 'string',
    )
  const id = witness?.detail.request_id
  const trace = request?.detail.trace_id
  const clipped = atlas.jobs.filter((j) => (j.end_ms ?? 0) > stop).length
  function move(next: number) {
    if (next < 0 || next >= atlas.jobs.length) return
    select(next)
    buttons.current[next]?.focus()
  }
  return (
    <div className="st-atlas">
      <div className="st-line">
        <div>
          <button aria-pressed={zoom} onClick={() => setZoom(true)}>
            到达窗口
          </button>
          <button aria-pressed={!zoom} onClick={() => setZoom(false)}>
            全貌
          </button>
        </div>
        <small>
          {ms(start)} — {ms(stop)}
          {clipped ? ' · ' + clipped + ' 个作业延伸至窗外 ›' : ''}
        </small>
      </div>
      <div className="st-inspector">
        <div className="st-line">
          <b>作业 {job.job_id}</b>
          <span>
            {job.gpus} 卡 · {job.worker_id ?? '未放置'}
          </span>
        </div>
        <div className="st-jobstats">
          <span>
            到达 <b>{ms(job.arrival_ms)}</b>
          </span>
          <span>
            等待 <b>{ms(waiting)}</b>
          </span>
          <span>
            开始 <b>{ms(job.start_ms)}</b>
          </span>
          <span>
            结束 <b>{ms(job.end_ms)}</b>
          </span>
        </div>
        {job.reason && (
          <p className="st-warn">
            拒绝原因 · {job.reason === 'exceeds_node_slots' ? '超过单节点槽位容量' : job.reason}
          </p>
        )}
        {witness && typeof id === 'string' ? (
          <div className="st-link">
            <button
              onClick={() =>
                jump({
                  request: id,
                  seq: witness.seq,
                  replica:
                    typeof witness.detail.replica_id === 'string'
                      ? witness.detail.replica_id
                      : undefined,
                })
              }
            >
              追踪合成请求 {id} ↗
            </button>
            <small>Trace · {typeof trace === 'string' ? trace : '未观测到'}</small>
          </div>
        ) : (
          <p>当前无该作业的合成请求记录。</p>
        )}
      </div>
      <p>竖线到达　黄色等待　绿色执行　› 超界裁剪　·　按 ↑ ↓ 选择作业</p>
      <div className="st-jobs" role="group" aria-label="PAI 作业时间轴">
        {atlas.jobs.map((j, i) => {
          const cut = (j.end_ms ?? 0) > stop
          return (
            <button
              key={j.job_id}
              aria-label={'作业 ' + j.job_id}
              aria-pressed={i === row}
              tabIndex={i === row ? 0 : -1}
              ref={(el) => {
                buttons.current[i] = el
              }}
              onClick={() => select(i)}
              onKeyDown={(e) => {
                const dest: Record<string, number> = {
                  ArrowDown: i + 1,
                  ArrowUp: i - 1,
                  Home: 0,
                  End: atlas.jobs.length - 1,
                }
                if (Object.hasOwn(dest, e.key)) {
                  e.preventDefault()
                  move(dest[e.key])
                }
              }}
              title={
                j.job_id +
                ' · ' +
                j.gpus +
                ' 卡 · ' +
                (j.reason ?? j.worker_id ?? '—') +
                (cut ? ' · 执行延伸至窗外' : '')
              }
            >
              <small>{j.job_id}</small>
              <svg viewBox="0 0 500 12" preserveAspectRatio="none" aria-hidden="true">
                {j.start_ms != null && j.end_ms != null && (
                  <>
                    <rect
                      x={x(j.arrival_ms)}
                      y="4"
                      width={Math.max(0, x(j.start_ms) - x(j.arrival_ms))}
                      height="4"
                      fill="#f8c46d"
                    />
                    <rect
                      x={x(j.start_ms)}
                      y="1"
                      width={Math.max(0, x(j.end_ms) - x(j.start_ms))}
                      height="10"
                      fill="#61e2bf"
                    />
                  </>
                )}
                <path
                  d={'M' + x(j.arrival_ms) + ' 0v12'}
                  stroke={j.worker_id ? '#aad6ff' : '#ff8358'}
                  vectorEffect="non-scaling-stroke"
                />
                {cut && <path d="M494 1l5 5-5 5" stroke="#f8c46d" strokeWidth="2" fill="none" />}
              </svg>
              <small>
                {j.worker_id ?? '未放置'}
                {cut ? ' ›' : ''}
              </small>
            </button>
          )
        })}
      </div>
      <p>作业时间使用转换后的模拟时钟。推理请求只复用到达计划，Token 由实验生成。</p>
    </div>
  )
}
