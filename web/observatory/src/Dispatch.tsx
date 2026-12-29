import type { Job } from './types'
import type { Frame } from './model'
import { jobColor } from './model'

// This diagram connects the selected task to its current node or the waiting state.
// It describes placement state, never a network or a physical interconnect.
export default function Dispatch({
  frame,
  job,
  time,
  start,
}: {
  frame: Frame
  job: Job
  time: number
  start: number
}) {
  const waiting = frame.queue.some((j) => j.id === job.id)
  const color = waiting ? '#f6b766' : jobColor(job.id)
  const nodes = frame.nodes.map((row) => row.includes(job.id))
  const running = nodes.some(Boolean)
  const arrived = time >= job.arrival_time
  const state = running ? '运行' : waiting ? '等待' : arrived ? '完成' : '待到达'
  const progress = running ? (time - start) / job.duration_seconds : arrived && !waiting ? 1 : 0
  return (
    <div
      className="dispatch"
      title={'J' + job.id + ' · ' + state + ' · ' + job.gpu_count + ' 卡 · 逻辑放置关系'}
      style={{ color: arrived ? color : '#77859b' }}
    >
      <svg viewBox="0 0 110 100" preserveAspectRatio="none" aria-hidden>
        {nodes.map((active, n) => {
          const y = (100 * (n + 0.5)) / nodes.length
          const path = 'M 42 50 H 52 C 74 50, 61 ' + y + ', 88 ' + y + ' H 109'
          return (
            <g key={n}>
              <path
                d={path}
                stroke={active || waiting ? 'currentColor' : '#3a485a'}
                strokeDasharray={waiting ? '4 4' : undefined}
                opacity={active || waiting ? 0.85 : 1}
              />
              {active && (
                <path
                  className="flow"
                  d={path}
                  pathLength="100"
                  stroke="currentColor"
                  strokeDasharray="14 86"
                />
              )}
              {waiting ? (
                <path
                  d={'M98 ' + (y - 5) + ' v10 M102 ' + (y - 5) + ' v10'}
                  stroke="currentColor"
                  strokeWidth="2"
                />
              ) : (
                <circle cx="107" cy={y} r="2.5" fill={active ? 'currentColor' : '#617286'} />
              )}
            </g>
          )
        })}
      </svg>
      <div className="hub">
        <svg viewBox="0 0 44 44">
          <circle cx="22" cy="22" r="20" fill="#101821" stroke="#324051" strokeWidth="2" />
          <circle
            className={waiting ? 'orbit' : ''}
            cx="22"
            cy="22"
            r="20"
            pathLength="100"
            transform="rotate(-90 22 22)"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeDasharray={waiting ? '12 13' : 100 * progress + ' 100'}
          />
        </svg>
        <b>J{job.id}</b>
        <small>{state}</small>
      </div>
    </div>
  )
}
