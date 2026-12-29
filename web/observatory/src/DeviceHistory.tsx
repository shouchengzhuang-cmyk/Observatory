import { useEffect, useState, type KeyboardEvent } from 'react'

export type DeviceSample = {
  device_index: number
  vendor: string
  accelerator_kind: string
  model: string
  health: string
  fake: boolean
  memory_total_mb: number
  memory_free_mb: number | null
  last_seen_at: string
  reserved: boolean
  task_id: string | null
  device_key?: string
  compute_arch?: string | null
  kubernetes_node_name?: string | null
  kubernetes_resource_name?: string | null
  capabilities?: string[]
  telemetry?: {
    source: 'nvml' | 'dcmi'
    sampled_at: string
    utilization_pct?: number
    temperature_c?: number
    power_w?: number
    driver_version?: string
  } | null
}

type Point = {
  at: string
  sampled: string | null
  driver: string | null
  memPct: number | null
  utilPct: number | null
  health: string
  reserved: boolean
  taskShort: string | null
  source: 'nvml' | 'dcmi' | null
  tempC: number | null
  powerW: number | null
}

const MAX_POINTS = 60
const W = 240
const H = 68
const PAD = 5

const clampPct = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null

const shortTask = (id: string | null): string | null =>
  id ? id.replace(/-/g, '').slice(0, 8) : null

const fmtTime = (iso: string): string => {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? new Date(t).toTimeString().slice(0, 8) : '--:--:--'
}

export const capacityOnly = (d: DeviceSample) =>
  !!d.kubernetes_resource_name || d.health === 'inventory-only'

export const toPoint = (d: DeviceSample, stamp: number): Point => {
  const t = d.telemetry
  const telemetry =
    !d.fake &&
    !capacityOnly(d) &&
    t &&
    Number.isFinite(Date.parse(t.sampled_at)) &&
    ((d.vendor === 'nvidia' && t.source === 'nvml') ||
      (d.vendor === 'huawei-ascend' && t.source === 'dcmi'))
      ? t
      : null
  return {
    at: new Date(stamp).toISOString(),
    sampled: telemetry?.sampled_at ?? null,
    driver: telemetry?.driver_version ?? null,
    memPct:
      !capacityOnly(d) && d.memory_total_mb > 0 && d.memory_free_mb !== null
        ? clampPct(((d.memory_total_mb - d.memory_free_mb) / d.memory_total_mb) * 100)
        : null,
    utilPct: clampPct(telemetry?.utilization_pct),
    health: d.health,
    reserved: d.reserved,
    taskShort: shortTask(d.task_id),
    source: telemetry?.source ?? null,
    tempC: typeof telemetry?.temperature_c === 'number' ? telemetry.temperature_c : null,
    powerW: typeof telemetry?.power_w === 'number' ? telemetry.power_w : null,
  }
}

const xAt = (i: number, n: number): number => (n <= 1 ? W / 2 : PAD + (i / (n - 1)) * (W - PAD * 2))
const yAt = (v: number): number => H - PAD - (v / 100) * (H - PAD * 2)

function gap(a: Point, b: Point) {
  const delta = Date.parse(b.at) - Date.parse(a.at)
  return delta > 15000 || delta < 0
}

function buildSeries(pts: Point[], pick: (p: Point) => number | null) {
  let d = ''
  const dots: Array<[number, number]> = []
  let open = false
  for (let i = 0; i < pts.length; i++) {
    if (i > 0 && gap(pts[i - 1], pts[i])) open = false
    const v = pick(pts[i])
    if (v === null) {
      open = false
      continue
    }
    const x = xAt(i, pts.length)
    const y = yAt(v)
    d += `${open ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`
    const isolatedLeft = !i || pick(pts[i - 1]) === null || gap(pts[i - 1], pts[i])
    const isolatedRight =
      i === pts.length - 1 || pick(pts[i + 1]) === null || gap(pts[i], pts[i + 1])
    if (isolatedLeft && isolatedRight) dots.push([x, y])
    open = true
  }
  return { d, dots }
}

export function DeviceHistory({
  device,
  stamp,
  stale,
}: {
  device: DeviceSample
  stamp: number
  stale: boolean
}) {
  const [state, setState] = useState<{
    points: Point[]
    cursor: number | null
  }>(() => ({
    points: [toPoint(device, stamp)],
    cursor: null,
  }))

  useEffect(() => {
    const pt = toPoint(device, stamp)
    setState(({ points, cursor }) => {
      const idx = points.findIndex((p) => p.at === pt.at)
      if (idx >= 0) {
        const copy = points.slice()
        copy[idx] = pt
        return { points: copy, cursor }
      }
      const merged = [...points, pt].sort((a, b) => a.at.localeCompare(b.at))
      const drop = Math.max(0, merged.length - MAX_POINTS)
      const nextPoints = drop > 0 ? merged.slice(drop) : merged
      const nextCursor = cursor === null ? null : Math.max(0, nextPoints.indexOf(points[cursor]))
      return { points: nextPoints, cursor: nextCursor }
    })
  }, [device, stamp])

  const { points, cursor } = state
  const last = Math.max(0, points.length - 1)
  const activeIdx = cursor === null ? last : Math.min(cursor, last)
  const active = points[activeIdx]
  const isLive = cursor === null
  const timeline = points.reduce<Array<{ at: string; text: string }>>((acc, p, i) => {
    const prev = i > 0 ? points[i - 1] : null
    const tags: string[] = []
    if (!prev || prev.health !== p.health)
      tags.push(prev ? `健康 ${prev.health}→${p.health}` : `健康 ${p.health}`)
    if (!prev || prev.reserved !== p.reserved || prev.taskShort !== p.taskShort) {
      tags.push(
        p.reserved
          ? p.taskShort
            ? `预留 #${p.taskShort}`
            : '预留(无可见任务)'
          : prev
            ? '已释放'
            : '未预留',
      )
    }
    if (tags.length) acc.push({ at: p.at, text: tags.join(' · ') })
    return acc
  }, [])

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const key = e.key
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
    setState(({ points, cursor }) => {
      const end = points.length - 1
      const i = cursor ?? end
      const next =
        key === 'Home' ? 0 : key === 'End' ? end : key === 'ArrowLeft' ? Math.max(0, i - 1) : i + 1
      return { points, cursor: next >= end ? null : next }
    })
    e.preventDefault()
  }

  return (
    <section className="odh-root" tabIndex={0} onKeyDown={onKeyDown} aria-label="设备会话历史观察">
      <div className="odh-meta">
        <span className="odh-tag">
          {device.fake ? '模拟' : capacityOnly(device) ? '逻辑容量' : '库存'}
        </span>
        <span className="odh-tag">
          {active.source ? `${active.source.toUpperCase()} 遥测` : '无厂商遥测'}
        </span>
        <span className="odh-tag">
          {device.kubernetes_resource_name
            ? `容量槽 ${device.kubernetes_resource_name}`
            : (device.compute_arch ?? '架构未知')}
        </span>
        {active.driver && <span>驱动 {active.driver}</span>}
      </div>
      <div className="odh-legend">
        <span className="odh-mem">
          显存占用 {active.memPct === null ? '空缺' : `${active.memPct.toFixed(0)}%`}
        </span>
        <span className="odh-util">
          {active.source === 'dcmi' ? 'AI Core' : '计算'}利用率{' '}
          {active.utilPct === null ? '空缺' : `${active.utilPct.toFixed(0)}%`}
        </span>
        {active.tempC !== null && <span className="odh-stat">{active.tempC}°C</span>}
        {active.powerW !== null && <span className="odh-stat">{active.powerW}W</span>}
        <span className="odh-time">
          {isLive ? (stale ? '上次成功' : '最新') : `历史 ${activeIdx + 1}/${points.length}`} ·{' '}
          {fmtTime(active.at)}
        </span>
      </div>
      <DeviceTrend points={points} activeIdx={activeIdx} />
      <div className="odh-controls">
        <input
          className="odh-slider"
          type="range"
          min={0}
          max={last}
          value={activeIdx}
          aria-label="历史样本位置"
          onChange={(e) => {
            const v = Number(e.target.value)
            setState((s) => ({ ...s, cursor: v >= last ? null : v }))
          }}
        />
        {!isLive && (
          <button
            className="odh-live"
            type="button"
            disabled={isLive}
            onClick={() => setState((s) => ({ ...s, cursor: null }))}
          >
            最新
          </button>
        )}
      </div>
      {device.kubernetes_node_name && <div>{device.kubernetes_node_name}</div>}
      {!!device.capabilities?.length && <div>{device.capabilities.join(' · ')}</div>}
      <ul className="odh-timeline">
        {timeline
          .filter((e) => e.at <= active.at)
          .slice(-4)
          .reverse()
          .map((ev) => (
            <li key={ev.at + ev.text} className="odh-event">
              <time className="odh-ev-time">{fmtTime(ev.at)}</time>
              <span className="odh-ev-text">{ev.text}</span>
            </li>
          ))}
      </ul>
      <p className="odh-note">
        按读取顺序 · {points.length}/{MAX_POINTS} · 预留不证明运行时绑定
        {active.sampled && <> · 遥测时间 {fmtTime(active.sampled)}</>}
      </p>
    </section>
  )
}

export function DeviceTrend({ points, activeIdx }: { points: Point[]; activeIdx: number }) {
  const active = points[activeIdx]
  const mem = buildSeries(points, (p) => p.memPct)
  const util = buildSeries(points, (p) => p.utilPct)
  const cx = xAt(activeIdx, points.length)

  return (
    <svg
      className="odh-chart"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      preserveAspectRatio="none"
      aria-label="显存占用与计算利用率趋势"
    >
      <line className="odh-grid" x1={PAD} y1={yAt(100)} x2={W - PAD} y2={yAt(100)} />
      <line className="odh-grid" x1={PAD} y1={yAt(50)} x2={W - PAD} y2={yAt(50)} />
      <line className="odh-grid" x1={PAD} y1={yAt(0)} x2={W - PAD} y2={yAt(0)} />
      {mem.d && <path className="odh-line-mem" d={mem.d} fill="none" />}
      {util.d && <path className="odh-line-util" d={util.d} fill="none" />}
      {mem.dots.map(([x, y], i) => (
        <circle key={`m${i}`} className="odh-dot-mem" cx={x} cy={y} r={2} />
      ))}
      {util.dots.map(([x, y], i) => (
        <circle key={`u${i}`} className="odh-dot-util" cx={x} cy={y} r={2} />
      ))}
      <line className="odh-cursor" x1={cx} y1={PAD} x2={cx} y2={H - PAD} />
      {active.memPct !== null && (
        <circle className="odh-focus-mem" cx={cx} cy={yAt(active.memPct)} r={2.8} />
      )}
      {active.utilPct !== null && (
        <circle className="odh-focus-util" cx={cx} cy={yAt(active.utilPct)} r={2.8} />
      )}
    </svg>
  )
}
