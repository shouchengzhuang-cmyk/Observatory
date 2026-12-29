import { useEffect, useState } from 'react'
import { api, fmt, seconds, url, type Entry, type Sample } from './model'

async function readSamples(id: string, signal: AbortSignal) {
  const rows: Sample[] = []
  let after = 0
  for (;;) {
    const page = await api<{ events: Entry[]; more: boolean }>(
      url(id) + '/events?limit=500&after=' + after,
      signal,
    )
    for (const e of page.events) {
      if (e.seq !== after + 1) throw Error('事件序号中断')
      after = e.seq
      if (e.kind === 'sample') rows.push(e.detail as Sample)
    }
    if (!page.more) return rows
    if (!page.events.length) throw Error('无效分页')
  }
}

export function PairTrend({ left, right }: { left: string; right: string }) {
  const [sets, load] = useState<Sample[][]>(),
    [hover, at] = useState<number>(),
    [metric, select] = useState('吞吐 req/s')
  useEffect(() => {
    const c = new AbortController()
    Promise.all([left, right].map((id) => readSamples(id, c.signal)))
      .then((data) => {
        if (!c.signal.aborted) load(data)
      })
      .catch(() => {
        if (!c.signal.aborted) load([])
      })
    return () => c.abort()
  }, [left, right])
  if (!sets) return <p>正在读取两组样本…</p>
  if (!sets.length || sets.some((s) => !s.length)) return <p>缺少完整采样，仅展示汇总。</p>
  const value = (s: Sample) => (metric === '吞吐 req/s' ? s.metrics.rps : s.metrics.e2e_ms.p95)
  const end = Math.max(...sets.map((s) => s.at(-1)!.elapsed_ms))
  if (!end) return <p>没有可对齐的时间跨度，仅展示汇总。</p>
  const max = sets.flat().reduce((v, s) => Math.max(v, value(s) ?? 0), 0)
  const measured = sets.some((rows) => rows.some((s) => value(s) != null))
  const x = (s: Sample) => (s.elapsed_ms / end) * 600
  const y = (n: number) => 69 - (n / (max || 1)) * 60
  const path = (samples: Sample[]) => {
    let start = true
    return samples
      .map((s) => {
        const v = value(s)
        if (v == null) {
          start = true
          return ''
        }
        const piece = (start ? 'M' : 'H') + x(s) + (start ? ' ' : 'V') + y(v)
        start = false
        return piece
      })
      .join('')
  }
  const points = sets.map((samples) =>
    hover == null
      ? samples.at(-1)
      : hover > samples.at(-1)!.elapsed_ms
        ? undefined
        : samples.findLast((s) => s.elapsed_ms <= hover),
  )
  return (
    <section className="st-pair">
      <div className="st-line">
        <select aria-label="对照趋势" value={metric} onChange={(e) => select(e.target.value)}>
          <option>吞吐 req/s</option>
          <option>端到端 P95 ms</option>
        </select>
        {points.map((p, i) => (
          <span key={i}>
            {i ? 'B' : 'A'} · {p ? fmt(value(p), 2) + ' @ ' + seconds(p.elapsed_ms) : '—'}
          </span>
        ))}
      </div>
      <svg
        viewBox="0 0 600 76"
        role="img"
        aria-label="按起点对齐两次运行"
        preserveAspectRatio="none"
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          at(((e.clientX - r.left) / r.width) * end)
        }}
        onPointerLeave={() => at(undefined)}
      >
        <path d="M0 9H600 M0 39H600 M0 69H600" stroke="#334458" strokeDasharray="3 3" fill="none" />
        {sets.map((s, i) => (
          <path
            key={i}
            d={path(s)}
            fill="none"
            stroke={i ? '#61e2bf' : '#80b5f5'}
            strokeWidth="1.7"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {hover != null && <path d={'M' + (hover / end) * 600 + ' 0V76'} stroke="#a3b2c3" />}
      </svg>
      <div className="st-line">
        <small>0 s</small>
        <small>
          起点对齐 · 累计值 ·{' '}
          {!measured ? '暂无读数' : max > 0 ? '纵轴 0–' + fmt(max, 3) : '全为 0'}
        </small>
        <small>{seconds(end)}</small>
      </div>
    </section>
  )
}
