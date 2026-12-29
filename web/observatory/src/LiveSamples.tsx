import { useState, useEffect } from 'react'
import { partial, time, type Feed, type Page, type Task } from './LiveData'

type Sample = { at: number; running: number; queued: number }
export function useSamples(feed: Feed<Page<Task>>) {
  const [samples, setSamples] = useState<Sample[]>([])
  const { data, stamp, error } = feed
  useEffect(() => {
    if (!data || !stamp || error || partial(data)) {
      setSamples([])
      return
    }
    const count = (status: string) => data.items.filter((t) => t.status === status).length
    const sample = { at: stamp, running: count('running'), queued: count('queued') }
    setSamples((old) => (old.at(-1)?.at === stamp ? old : [...old.slice(-29), sample]))
  }, [stamp, error, data])
  return samples
}

export function LoadHistory({ samples }: { samples: Sample[] }) {
  if (!samples.length) return null
  const peak = Math.max(...samples.map((s) => Math.max(s.running, s.queued)))
  const scale = Math.max(1, peak)
  return (
    <div className="ol-history">
      <div>
        <span>运行</span>
        <span>入队</span>
        <small>
          最近 {samples.length} 次完整采样 · 峰值 {peak}
        </small>
      </div>
      <svg
        viewBox="0 0 360 58"
        role="img"
        aria-label="按采样先后排列的运行与入队任务数，悬停查看采样时间"
      >
        {[5, 28, 51].map((y) => (
          <path key={y} d={'M0 ' + y + ' H360'} stroke="#304054" strokeDasharray="2 3" />
        ))}
        {samples.map((s, i) => (
          <g key={s.at} transform={'translate(' + (30 - samples.length + i) * 12 + ' 0)'}>
            <title>
              {time(s.at)} · 运行 {s.running} · 入队 {s.queued}
            </title>
            <rect width="12" height="58" fill="transparent" />
            {[s.running, s.queued].map((n, k) => (
              <rect
                key={k}
                className="ol-sample"
                x={1 + k * 5}
                y={51 - (46 * n) / scale}
                height={(46 * n) / scale}
                width="4"
                fill={k ? '#f8b55f' : '#60e5c4'}
              />
            ))}
          </g>
        ))}
      </svg>
    </div>
  )
}
