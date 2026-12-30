import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import Teach from './learn/Teach'

type Ev = { stage: string; elapsed_ms: number; detail: string | null }
type Kind = 'std' | 'chunk' | 'token' | 'warn' | 'err'
const STAGES: Record<string, { label: string; kind: Kind }> = {
  authenticated: { label: '鉴权通过', kind: 'std' },
  route_selected: { label: '路由选定', kind: 'std' },
  replica_acquired: { label: '获取副本', kind: 'std' },
  dispatch: { label: '请求派发', kind: 'std' },
  headers: { label: '响应头到达', kind: 'std' },
  first_chunk: { label: '流式首包', kind: 'chunk' },
  first_token: { label: '首个 Token', kind: 'token' },
  stream_end: { label: '流式结束', kind: 'std' },
  client_disconnect: { label: '客户端断开', kind: 'err' },
  error: { label: '请求异常', kind: 'err' },
  response: { label: '响应完成', kind: 'std' },
  fallback: { label: '降级回退', kind: 'warn' },
  release: { label: '释放请求', kind: 'std' },
  usage: { label: '用量结算', kind: 'std' },
}
const ROW_H = 32,
  TOP_H = 32,
  BOT_H = 20
const fmtMs = (v: number) => (Number.isInteger(v) ? `${v} ms` : `${v.toFixed(1)} ms`)
const fmtPct = (d: number, t: number) =>
  t <= 0 ? '—' : d === 0 ? '0%' : d / t < 0.001 ? '<0.1%' : `${((d / t) * 100).toFixed(1)}%`
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const colorOf = (k: Kind, peak: boolean) =>
  k === 'err' ? '#f87171' : k === 'token' || k === 'warn' || peak ? '#ffbd65' : '#59e1c0'

export default function Waterfall({
  events,
  duration,
}: {
  events: { stage: string; elapsed_ms: number; detail: string | null }[]
  duration: number | null
}) {
  const uid = useId().replace(/:/g, '')
  const boxRef = useRef<HTMLDivElement | null>(null)
  const rowRefs = useRef<(SVGGElement | null)[]>([])
  const [w, setW] = useState(840)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [focusIdx, setFocusIdx] = useState<number | null>(null)

  useEffect(() => {
    const el = boxRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const sync = (n: number) => setW(Math.max(480, Math.floor(n)))
    sync(el.clientWidth || 840)
    const ro = new ResizeObserver((es) => {
      if (es[0]) sync(es[0].contentRect.width)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { rows, hasDur, realTotal, scaleMax, longestIdx, chunkRow, tokenRow } = useMemo(() => {
    const sorted = events
      .map((e: Ev, i: number) => ({ ...e, i }))
      .filter((e) => Number.isFinite(e.elapsed_ms))
      .sort((a, b) => a.elapsed_ms - b.elapsed_ms || a.i - b.i)
    let prev = 0,
      longestIdx = -1,
      maxDelta = 0
    const rows = sorted.map((e, idx) => {
      const start = Math.max(0, prev),
        end = Math.max(0, e.elapsed_ms),
        delta = Math.max(0, end - start)
      prev = Math.max(prev, end)
      if (delta > maxDelta) {
        maxDelta = delta
        longestIdx = idx
      }
      const meta = STAGES[e.stage] ?? { label: e.stage, kind: 'std' as Kind }
      return { ...e, start, end, delta, ...meta }
    })
    const maxEnd = rows.length ? rows[rows.length - 1].end : 0
    const hasDur = duration !== null && Number.isFinite(duration) && duration >= 0
    const realTotal = hasDur ? Math.max(duration, maxEnd) : maxEnd
    return {
      rows,
      hasDur,
      realTotal,
      scaleMax: realTotal > 0 ? realTotal : 1,
      longestIdx,
      chunkRow: rows.find((r) => r.stage === 'first_chunk') ?? null,
      tokenRow: rows.find((r) => r.stage === 'first_token') ?? null,
    }
  }, [events, duration])

  const [position, setPosition] = useState<number | null>(null)
  const [speed, setSpeed] = useState(1)
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    if (!playing) return
    let last = performance.now()
    let frame = requestAnimationFrame(tick)
    function tick(now: number) {
      const dt = Math.max(0, now - last)
      last = now
      setPosition((p) => Math.min(1, (p ?? 0) + (dt * speed) / 6000))
      frame = requestAnimationFrame(tick)
    }
    return () => cancelAnimationFrame(frame)
  }, [playing, speed])
  useEffect(() => {
    if (position === 1) setPlaying(false)
  }, [position])
  const cursor = position === null ? null : position * realTotal
  const reached = cursor === null ? -1 : rows.filter((r) => r.end <= cursor).length - 1
  const activeIdx = hoverIdx ?? focusIdx ?? (reached >= 0 ? reached : null)
  const active = activeIdx !== null ? (rows[activeIdx] ?? null) : null
  const longest = longestIdx >= 0 ? rows[longestIdx] : null
  const labelW = w < 620 ? 116 : 154,
    statW = w < 620 ? 124 : w > 1100 ? 195 : 158
  const trackX = labelW + 8,
    trackW = Math.max(180, w - labelW - statW - 16)
  const dataBottom = TOP_H + Math.max(1, rows.length) * ROW_H
  const svgH = dataBottom + BOT_H
  const toX = (ms: number) => trackX + (Math.min(Math.max(0, ms), scaleMax) / scaleMax) * trackW
  const clampX = (x: number, pad: number) =>
    Math.max(trackX + pad, Math.min(trackX + trackW - pad, x))
  const ticks = realTotal > 0 ? [0, 0.25, 0.5, 0.75, 1] : [0]

  const jumpLongest = () => {
    if (longestIdx < 0) return
    setHoverIdx(null)
    setFocusIdx(longestIdx)
    rowRefs.current[longestIdx]?.focus()
  }
  const onRowKey = (e: KeyboardEvent<SVGGElement>, i: number) => {
    const n = rows.length
    if (!n) return
    const next =
      e.key === 'ArrowDown'
        ? (i + 1) % n
        : e.key === 'ArrowUp'
          ? (i - 1 + n) % n
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : -1
    if (e.key === 'Escape') {
      setFocusIdx(null)
      setHoverIdx(null)
      return
    }
    if (next < 0) return
    e.preventDefault()
    setHoverIdx(null)
    setFocusIdx(next)
    rowRefs.current[next]?.focus()
  }

  return (
    <div ref={boxRef} className="ow-wf">
      <div className="ow-inner">
        <div className="ow-bar-top">
          <div className="ow-chips">
            <span className="ow-chip">
              {hasDur
                ? `总耗时 ${fmtMs(duration!)}`
                : rows.length
                  ? `观测 ${fmtMs(realTotal)}`
                  : '总耗时 —'}
            </span>
            {chunkRow && <span className="ow-chip ow-chip-chunk">首包 {fmtMs(chunkRow.end)}</span>}
            {tokenRow && (
              <span className="ow-chip ow-chip-token">首 Token {fmtMs(tokenRow.end)}</span>
            )}
            {chunkRow && tokenRow && tokenRow.end >= chunkRow.end && (
              <span className="ow-chip">首包→首 Token +{fmtMs(tokenRow.end - chunkRow.end)}</span>
            )}
          </div>
          <button type="button" className="ow-btn" onClick={jumpLongest} disabled={!longest}>
            {longest ? `最长间隔至 ${longest.label} +${fmtMs(longest.delta)}` : '无显著最长区间'}
          </button>
        </div>
        {hasDur && realTotal > 0 && (
          <div className="ow-play">
            <select
              aria-label="链路回放倍速"
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
            >
              {[0.5, 1, 2, 4].map((n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                setFocusIdx(null)
                if (position === null || position === 1) setPosition(0)
                setPlaying(!playing)
              }}
            >
              {playing ? '暂停' : position === null || position === 1 ? '回放链路' : '继续'}
            </button>
            <input
              aria-label="链路回放位置"
              type="range"
              min={0}
              max={1000}
              value={Math.round((position ?? 0) * 1000)}
              onChange={(e) => {
                setPlaying(false)
                setFocusIdx(null)
                setPosition(e.target.valueAsNumber / 1000)
              }}
            />
            <span>
              {cursor === null
                ? '回放 · ' + 6 / speed + ' s'
                : fmtMs(cursor) + ' / ' + fmtMs(realTotal)}
            </span>
          </div>
        )}
        <svg
          className="ow-svg"
          width={w}
          height={svgH}
          viewBox={`0 0 ${w} ${svgH}`}
          role="group"
          aria-label="阶段时序瀑布图"
        >
          <defs>
            <linearGradient id={`${uid}-t`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#2ab094" />
              <stop offset="100%" stopColor="#59e1c0" />
            </linearGradient>
            <linearGradient id={`${uid}-a`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#d98a2b" />
              <stop offset="100%" stopColor="#ffbd65" />
            </linearGradient>
            <linearGradient id={`${uid}-e`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#c94444" />
              <stop offset="100%" stopColor="#f87171" />
            </linearGradient>
          </defs>
          {ticks.map((t) => {
            const x = trackX + t * trackW
            const anchor = t === 0 ? 'start' : t === 1 ? 'end' : 'middle'
            return (
              <g key={t}>
                <line className="ow-grid" x1={x} y1={TOP_H} x2={x} y2={dataBottom} />
                <text
                  opacity={active && Math.abs(x - toX(active.end)) < 76 ? 0 : 1}
                  className="ow-tick"
                  x={x}
                  y={13}
                  textAnchor={anchor}
                >
                  {fmtMs(realTotal * t)}
                </text>
              </g>
            )
          })}
          <line className="ow-axis" x1={trackX} y1={TOP_H} x2={trackX + trackW} y2={TOP_H} />
          {chunkRow && (
            <g pointerEvents="none">
              <line
                className="ow-ref-chunk"
                x1={toX(chunkRow.end)}
                y1={TOP_H}
                x2={toX(chunkRow.end)}
                y2={dataBottom}
              />
              <text
                className="ow-ref-lbl ow-c-chunk"
                x={clampX(toX(chunkRow.end), 22)}
                y={26}
                textAnchor="middle"
              >
                首包
              </text>
            </g>
          )}
          {tokenRow && (
            <g pointerEvents="none">
              <line
                className="ow-ref-token"
                x1={toX(tokenRow.end)}
                y1={TOP_H}
                x2={toX(tokenRow.end)}
                y2={dataBottom}
              />
              <text
                className="ow-ref-lbl ow-c-token"
                x={clampX(toX(tokenRow.end), 28)}
                y={svgH - 5}
                textAnchor="middle"
              >
                首 Token
              </text>
            </g>
          )}
          {rows.length === 0 ? (
            <text className="ow-empty" x={w / 2} y={TOP_H + 20} textAnchor="middle">
              暂无事件数据
            </text>
          ) : (
            rows.map((r, i) => {
              const y = TOP_H + i * ROW_H,
                cy = y + ROW_H / 2,
                x1 = toX(r.start),
                x2 = toX(r.end)
              const isPeak = i === longestIdx,
                isCur = i === activeIdx
              const fill =
                r.kind === 'err'
                  ? `url(#${uid}-e)`
                  : r.kind === 'token' || r.kind === 'warn' || isPeak
                    ? `url(#${uid}-a)`
                    : `url(#${uid}-t)`
              const col = colorOf(r.kind, isPeak)
              return (
                <g
                  key={`${r.stage}-${r.i}`}
                  ref={(el) => {
                    rowRefs.current[i] = el
                  }}
                  opacity={cursor !== null && r.end > cursor && !isCur ? 0.42 : 1}
                  className={`ow-row${isCur ? ' ow-row-on' : ''}`}
                  tabIndex={0}
                  role="group"
                  aria-label={`${r.label}，耗时 ${fmtMs(r.delta)}，占比 ${fmtPct(r.delta, realTotal)}，累计 ${fmtMs(r.end)}`}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                  onFocus={() => setFocusIdx(i)}
                  onBlur={() => setFocusIdx((p) => (p === i ? null : p))}
                  onKeyDown={(e) => onRowKey(e, i)}
                >
                  <rect
                    className={i % 2 ? 'ow-bg ow-bg-alt' : 'ow-bg'}
                    x={0}
                    y={y}
                    width={w}
                    height={ROW_H}
                  />
                  {r.kind === 'token' ? (
                    <polygon
                      points={`14,${cy - 4.5} 18.5,${cy} 14,${cy + 4.5} 9.5,${cy}`}
                      fill="#ffbd65"
                    />
                  ) : r.kind === 'chunk' ? (
                    <g>
                      <circle
                        cx={14}
                        cy={cy}
                        r={5}
                        fill="none"
                        stroke="#59e1c0"
                        strokeWidth={1.2}
                      />
                      <circle cx={14} cy={cy} r={2.3} fill="#59e1c0" />
                    </g>
                  ) : (
                    <circle cx={14} cy={cy} r={3} fill={col} />
                  )}
                  <text className={`ow-lbl${isPeak ? ' ow-c-token' : ''}`} x={25} y={cy + 4}>
                    {clip(r.label, w < 620 ? 8 : 11)}
                  </text>
                  {r.delta > 0 ? (
                    <rect
                      className="ow-bar"
                      x={x1}
                      y={y + 10}
                      width={Math.max(1.5, x2 - x1)}
                      height={12}
                      rx={3}
                      fill={fill}
                      stroke={isPeak ? '#ffbd65' : 'none'}
                      strokeWidth={isPeak ? 1.2 : 0}
                    />
                  ) : (
                    <line x1={x2} y1={y + 8} x2={x2} y2={y + 24} stroke={col} strokeWidth={1.5} />
                  )}
                  {r.kind === 'chunk' && (
                    <g>
                      <circle
                        className="ow-ping"
                        cx={x2}
                        cy={cy}
                        r={6}
                        fill="none"
                        stroke="#59e1c0"
                        strokeWidth={1.2}
                      />
                      <circle cx={x2} cy={cy} r={3} fill="#59e1c0" />
                    </g>
                  )}
                  {r.kind === 'token' && (
                    <g>
                      <polygon
                        className="ow-ping"
                        points={`${x2},${cy - 6.5} ${x2 + 6.5},${cy} ${x2},${cy + 6.5} ${x2 - 6.5},${cy}`}
                        fill="none"
                        stroke="#ffbd65"
                        strokeWidth={1.2}
                      />
                      <polygon
                        points={`${x2},${cy - 4} ${x2 + 4},${cy} ${x2},${cy + 4} ${x2 - 4},${cy}`}
                        fill="#ffbd65"
                      />
                    </g>
                  )}
                  {r.delta === 0 && r.kind !== 'chunk' && r.kind !== 'token' && (
                    <circle cx={x2} cy={cy} r={2.6} fill={col} />
                  )}
                  <text
                    className={`ow-stat${isPeak ? ' ow-c-token' : ''}`}
                    x={w - 10}
                    y={cy + 4}
                    textAnchor="end"
                  >{`+${fmtMs(r.delta)} · ${fmtPct(r.delta, realTotal)}`}</text>
                </g>
              )
            })
          )}
          {cursor !== null && (
            <line
              className="ow-head"
              x1={toX(cursor)}
              x2={toX(cursor)}
              y1={TOP_H}
              y2={dataBottom}
              pointerEvents="none"
            />
          )}
          {active &&
            (() => {
              const ax1 = toX(active.start),
                ax2 = toX(active.end),
                ac = colorOf(active.kind, activeIdx === longestIdx),
                pillX = clampX(ax2, 34)
              return (
                <g className="ow-guide" pointerEvents="none">
                  {active.delta > 0 && (
                    <>
                      <rect
                        x={ax1}
                        y={TOP_H}
                        width={Math.max(1.5, ax2 - ax1)}
                        height={dataBottom - TOP_H}
                        fill={ac}
                        opacity={0.08}
                      />
                      <line
                        x1={ax1}
                        y1={TOP_H}
                        x2={ax1}
                        y2={dataBottom}
                        stroke={ac}
                        strokeWidth={1}
                        strokeDasharray="3 3"
                        opacity={0.6}
                      />
                    </>
                  )}
                  <line
                    x1={ax2}
                    y1={TOP_H - 2}
                    x2={ax2}
                    y2={dataBottom + 2}
                    stroke={ac}
                    strokeWidth={1.5}
                  />
                  <rect
                    x={pillX - 32}
                    y={2}
                    width={64}
                    height={17}
                    rx={4}
                    fill="#0e1722"
                    stroke={ac}
                    strokeWidth={1}
                  />
                  <text
                    className="ow-pill"
                    x={pillX}
                    y={13.5}
                    textAnchor="middle"
                    fill={ac}
                  >{`@${fmtMs(active.end)}`}</text>
                </g>
              )
            })()}
        </svg>
        <div className="ow-foot" aria-live="polite">
          {active ? (
            <>
              <span className="ow-foot-k">
                {active.label} ({active.stage})
              </span>
              <span>{`${fmtMs(active.start)} → ${fmtMs(active.end)} · +${fmtMs(active.delta)} (${fmtPct(active.delta, realTotal)})`}</span>
              {active.detail && <span className="ow-foot-d">{active.detail}</span>}
            </>
          ) : (
            <span className="ow-foot-m">悬停或 Tab / 方向键聚焦事件行，查看引线与明细</span>
          )}
        </div>
        {rows.length > 0 && (
          <Teach
            label="讲解时序"
            source={{
              mode: 'gateway',
              index: reached >= 0 ? reached : 0,
              rows: rows.map(({ stage, label, elapsed_ms }) => ({ stage, label, elapsed_ms })),
            }}
          />
        )}
      </div>
    </div>
  )
}
