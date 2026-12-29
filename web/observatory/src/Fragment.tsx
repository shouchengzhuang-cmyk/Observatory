import { useMemo, type CSSProperties } from 'react'
import type { Policy, Result, Run } from './types'
import { frames, labels, num, policies } from './model'

type BlockKind = 'shortage' | 'strict' | 'side'

type IntervalEvidence = {
  start: number
  end: number
  jobId: number
  need: number
  sumFree: number
  maxFree: number
  sideReason?: string
}

type PolicyAnalysis = {
  policy: Policy
  hasTrace: boolean
  traceMessage: string | null
  errorMessage: string | null
  spanSec: number
  totalBlockedSec: number
  shortageSec: number
  strictFragSec: number
  strictFragGpuSec: number
  sideConstraintSec: number
  legacyFrameGpuSec: number
  legacySummaryGpuSec: number
  overloadLegacyGpuSec: number
  sideLegacyGpuSec: number
  legacyDeltaGpuSec: number
  recheckDriftGpuSec: number
  firstStrict: IntervalEvidence | null
  firstShortage: IntervalEvidence | null
  firstSide: IntervalEvidence | null
}

const REASON_LABEL: Record<string, string> = {
  memory: '内存不足',
  cpu: 'CPU 不足',
  concurrency: '并发已满',
}

const COLORS = {
  strict: '#f59e0b',
  shortage: '#f87171',
  side: '#60a5fa',
  legacy: '#a78bfa',
  ok: '#34d399',
  text: '#e6edf7',
  muted: '#9aa7bc',
  dim: '#738299',
  panel: 'rgba(17, 22, 31, 0.92)',
  card: 'rgba(255, 255, 255, 0.03)',
  cell: 'rgba(255, 255, 255, 0.035)',
  track: 'rgba(255, 255, 255, 0.08)',
  border: 'rgba(255, 255, 255, 0.09)',
  borderSoft: 'rgba(255, 255, 255, 0.06)',
}

const STYLES: Record<string, CSSProperties> = {
  root: {
    width: '100%',
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    padding: 10,
    borderRadius: 10,
    background: COLORS.panel,
    border: `1px solid ${COLORS.border}`,
    color: COLORS.text,
    fontFamily:
      'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    fontSize: 12,
    lineHeight: 1.45,
    fontVariantNumeric: 'tabular-nums',
  },
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: 3,
  },
  titleRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    flexWrap: 'wrap',
  },
  title: {
    margin: 0,
    fontSize: 13,
    fontWeight: 600,
    color: COLORS.text,
  },
  tag: {
    fontSize: 10,
    padding: '1px 6px',
    borderRadius: 999,
    background: 'rgba(245, 158, 11, 0.14)',
    color: '#fbbf24',
    border: '1px solid rgba(245, 158, 11, 0.3)',
    whiteSpace: 'nowrap',
  },
  subtitle: {
    margin: 0,
    fontSize: 11,
    color: COLORS.muted,
  },
  legend: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px 10px',
    padding: '6px 8px',
    borderRadius: 7,
    background: COLORS.cell,
    border: `1px solid ${COLORS.borderSoft}`,
    fontSize: 11,
    color: COLORS.muted,
  },
  legendItem: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    whiteSpace: 'nowrap',
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: 7,
    padding: 9,
    borderRadius: 8,
    background: COLORS.card,
    border: `1px solid ${COLORS.border}`,
    minWidth: 0,
  },
  cardHead: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  policyName: {
    fontSize: 12,
    fontWeight: 600,
    color: COLORS.text,
  },
  barSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  barLabelRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    fontSize: 11,
    color: COLORS.muted,
  },
  track: {
    width: '100%',
    height: 10,
    borderRadius: 999,
    background: COLORS.track,
    overflow: 'hidden',
    display: 'flex',
    border: `1px solid ${COLORS.borderSoft}`,
    boxSizing: 'border-box',
  },
  miniTrack: {
    width: '100%',
    height: 6,
    borderRadius: 999,
    background: COLORS.track,
    overflow: 'hidden',
    boxSizing: 'border-box',
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gap: 6,
  },
  metricBox: {
    padding: '5px 7px',
    borderRadius: 6,
    background: COLORS.cell,
    border: `1px solid ${COLORS.borderSoft}`,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
  },
  metricLabel: {
    fontSize: 10,
    color: COLORS.muted,
    display: 'flex',
    alignItems: 'center',
    gap: 4,
  },
  metricValue: {
    fontSize: 12,
    fontWeight: 600,
    color: COLORS.text,
    overflowWrap: 'anywhere',
  },
  metricSub: {
    fontSize: 10,
    color: COLORS.dim,
    overflowWrap: 'anywhere',
  },
  diffBox: {
    padding: '5px 7px',
    borderRadius: 6,
    background: 'rgba(167, 139, 250, 0.08)',
    border: '1px solid rgba(167, 139, 250, 0.22)',
    fontSize: 11,
    color: '#d8cbff',
    overflowWrap: 'anywhere',
  },
  evidenceBox: {
    padding: '6px 7px',
    borderRadius: 6,
    background: 'rgba(255, 255, 255, 0.025)',
    border: `1px solid ${COLORS.borderSoft}`,
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    fontSize: 11,
    color: COLORS.muted,
    overflowWrap: 'anywhere',
  },
  evidenceRow: {
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
  },
  noTraceBox: {
    padding: '7px 8px',
    borderRadius: 6,
    background: 'rgba(248, 113, 113, 0.08)',
    border: '1px solid rgba(248, 113, 113, 0.28)',
    color: '#fecaca',
    fontSize: 11,
    overflowWrap: 'anywhere',
  },
  footerNote: {
    fontSize: 10,
    color: COLORS.dim,
    borderTop: `1px solid ${COLORS.borderSoft}`,
    paddingTop: 6,
  },
}

const SWATCH_PATTERN: Record<BlockKind | 'legacy', string> = {
  strict: COLORS.strict,
  shortage: 'repeating-linear-gradient(135deg, #f87171 0px, #f87171 4px, #dc2626 4px, #dc2626 7px)',
  side: 'repeating-linear-gradient(90deg, #60a5fa 0px, #60a5fa 3px, #2563eb 3px, #2563eb 5px)',
  legacy: COLORS.legacy,
}

function findSideReason(result: Result, time: number, jobId: number): string | undefined {
  let matched = result.events.find((e) => e.kind === 'wait' && e.job === jobId && e.time === time)
  if (!matched) {
    for (let i = result.events.length - 1; i >= 0; i -= 1) {
      const e = result.events[i]
      if (e.kind === 'wait' && e.job === jobId && e.time <= time) {
        matched = e
        break
      }
    }
  }
  if (!matched || matched.candidates.length === 0) return undefined
  const labelsFound = Array.from(
    new Set(
      matched.candidates.map((c) => (c.reason ? REASON_LABEL[c.reason] : '')).filter(Boolean),
    ),
  )
  return labelsFound.length > 0 ? labelsFound.join('、') : undefined
}

function analyzePolicy(run: Run, policy: Policy): PolicyAnalysis {
  const result: Result = run.results[policy]
  const legacySummaryGpuSec = result.summary.fragmented_gpu_seconds

  if (!result.trace_available) {
    return {
      policy,
      hasTrace: false,
      traceMessage: '无轨迹数据（trace_available 为 false），无法按帧拆分严格碎片与过载指标。',
      errorMessage: null,
      spanSec: Math.max(0, result.summary.makespan_seconds),
      totalBlockedSec: 0,
      shortageSec: 0,
      strictFragSec: 0,
      strictFragGpuSec: 0,
      sideConstraintSec: 0,
      legacyFrameGpuSec: 0,
      legacySummaryGpuSec,
      overloadLegacyGpuSec: 0,
      sideLegacyGpuSec: 0,
      legacyDeltaGpuSec: 0,
      recheckDriftGpuSec: 0,
      firstStrict: null,
      firstShortage: null,
      firstSide: null,
    }
  }

  if (result.events.length === 0) {
    return {
      policy,
      hasTrace: false,
      traceMessage: '事件轨迹为空，无法采样相邻时刻差与首个阻塞区间。',
      errorMessage: null,
      spanSec: Math.max(0, result.summary.makespan_seconds),
      totalBlockedSec: 0,
      shortageSec: 0,
      strictFragSec: 0,
      strictFragGpuSec: 0,
      sideConstraintSec: 0,
      legacyFrameGpuSec: 0,
      legacySummaryGpuSec,
      overloadLegacyGpuSec: 0,
      sideLegacyGpuSec: 0,
      legacyDeltaGpuSec: 0,
      recheckDriftGpuSec: 0,
      firstStrict: null,
      firstShortage: null,
      firstSide: null,
    }
  }

  let fs: ReturnType<typeof frames>
  try {
    fs = frames(run.input, result)
  } catch (err) {
    return {
      policy,
      hasTrace: false,
      traceMessage: null,
      errorMessage: err instanceof Error ? err.message : '轨迹重建失败',
      spanSec: Math.max(0, result.summary.makespan_seconds),
      totalBlockedSec: 0,
      shortageSec: 0,
      strictFragSec: 0,
      strictFragGpuSec: 0,
      sideConstraintSec: 0,
      legacyFrameGpuSec: 0,
      legacySummaryGpuSec,
      overloadLegacyGpuSec: 0,
      sideLegacyGpuSec: 0,
      legacyDeltaGpuSec: 0,
      recheckDriftGpuSec: 0,
      firstStrict: null,
      firstShortage: null,
      firstSide: null,
    }
  }

  let shortageSec = 0
  let strictFragSec = 0
  let strictFragGpuSec = 0
  let sideConstraintSec = 0
  let legacyFrameGpuSec = 0
  let overloadLegacyGpuSec = 0
  let sideLegacyGpuSec = 0

  let activeKind: BlockKind | null = null
  let activeEvidence: IntervalEvidence | null = null
  let firstStrict: IntervalEvidence | null = null
  let firstShortage: IntervalEvidence | null = null
  let firstSide: IntervalEvidence | null = null

  for (let i = 0; i < fs.length; i += 1) {
    const frame = fs[i]
    const nextTime = i + 1 < fs.length ? fs[i + 1].time : frame.until
    const dt = Math.max(0, nextTime - frame.time)
    if (dt <= 0) continue

    if (frame.queue.length === 0) {
      activeKind = null
      activeEvidence = null
      continue
    }

    const head = frame.queue[0]
    const need = head.gpu_count
    const sumFree = frame.free.reduce((acc, v) => acc + v, 0)
    const maxFree = frame.free.length > 0 ? Math.max(...frame.free) : 0
    const frameLegacyGpuSec = frame.frag * dt
    legacyFrameGpuSec += frameLegacyGpuSec

    let kind: BlockKind
    if (sumFree < need) {
      kind = 'shortage'
      shortageSec += dt
      overloadLegacyGpuSec += frameLegacyGpuSec
    } else if (maxFree < need) {
      kind = 'strict'
      strictFragSec += dt
      strictFragGpuSec += sumFree * dt
    } else {
      kind = 'side'
      sideConstraintSec += dt
      sideLegacyGpuSec += frameLegacyGpuSec
    }

    if (
      activeKind === kind &&
      activeEvidence !== null &&
      Math.abs(activeEvidence.end - frame.time) <= 1e-9
    ) {
      activeEvidence.end = nextTime
    } else {
      const evidence: IntervalEvidence = {
        start: frame.time,
        end: nextTime,
        jobId: head.id,
        need,
        sumFree,
        maxFree,
        sideReason: kind === 'side' ? findSideReason(result, frame.time, head.id) : undefined,
      }
      activeKind = kind
      activeEvidence = evidence
      if (kind === 'strict' && firstStrict === null) firstStrict = evidence
      if (kind === 'shortage' && firstShortage === null) firstShortage = evidence
      if (kind === 'side' && firstSide === null) firstSide = evidence
    }
  }

  const totalBlockedSec = shortageSec + strictFragSec + sideConstraintSec
  const frameSpan = fs.length > 0 ? Math.max(0, fs[fs.length - 1].until - fs[0].time) : 0
  const spanSec = Math.max(frameSpan, totalBlockedSec, result.summary.makespan_seconds)
  const legacyDeltaGpuSec = legacySummaryGpuSec - strictFragGpuSec
  const recheckDriftGpuSec = legacyFrameGpuSec - legacySummaryGpuSec

  return {
    policy,
    hasTrace: true,
    traceMessage: null,
    errorMessage: null,
    spanSec,
    totalBlockedSec,
    shortageSec,
    strictFragSec,
    strictFragGpuSec,
    sideConstraintSec,
    legacyFrameGpuSec,
    legacySummaryGpuSec,
    overloadLegacyGpuSec,
    sideLegacyGpuSec,
    legacyDeltaGpuSec,
    recheckDriftGpuSec,
    firstStrict,
    firstShortage,
    firstSide,
  }
}

function pct(value: number, total: number): number {
  if (total <= 0 || value <= 0) return 0
  return Math.min(100, (value / total) * 100)
}

function statusBadge(item: PolicyAnalysis): { text: string; style: CSSProperties } {
  if (!item.hasTrace) {
    return {
      text: item.errorMessage ? '轨迹异常' : '无轨迹',
      style: {
        fontSize: 10,
        padding: '1px 6px',
        borderRadius: 999,
        background: 'rgba(248, 113, 113, 0.14)',
        color: '#fca5a5',
        border: '1px solid rgba(248, 113, 113, 0.3)',
      },
    }
  }
  if (item.strictFragSec > 0) {
    return {
      text: '存在严格碎片',
      style: {
        fontSize: 10,
        padding: '1px 6px',
        borderRadius: 999,
        background: 'rgba(245, 158, 11, 0.16)',
        color: '#fcd34d',
        border: '1px solid rgba(245, 158, 11, 0.32)',
      },
    }
  }
  if (item.shortageSec > 0 || item.sideConstraintSec > 0) {
    return {
      text: item.shortageSec > 0 ? '总容量不足' : '伴随条件受限',
      style: {
        fontSize: 10,
        padding: '1px 6px',
        borderRadius: 999,
        background: 'rgba(96, 165, 250, 0.15)',
        color: '#93c5fd',
        border: '1px solid rgba(96, 165, 250, 0.3)',
      },
    }
  }
  return {
    text: '无队首阻塞',
    style: {
      fontSize: 10,
      padding: '1px 6px',
      borderRadius: 999,
      background: 'rgba(52, 211, 153, 0.14)',
      color: '#6ee7b7',
      border: '1px solid rgba(52, 211, 153, 0.3)',
    },
  }
}

function Swatch({ kind }: { kind: BlockKind | 'legacy' }) {
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-block',
        width: 9,
        height: 9,
        borderRadius: 2,
        background: SWATCH_PATTERN[kind],
        flexShrink: 0,
      }}
    />
  )
}

export default function Fragment({ run }: { run: Run }) {
  const report = useMemo(() => {
    const items = policies.map((policy) => analyzePolicy(run, policy))
    const maxSpanSec = items.reduce((m, item) => Math.max(m, item.spanSec), 0)
    const maxGpuSec = items.reduce(
      (m, item) =>
        Math.max(m, item.strictFragGpuSec, item.legacySummaryGpuSec, item.legacyFrameGpuSec),
      0,
    )
    return { items, maxSpanSec, maxGpuSec }
  }, [run])

  return (
    <section aria-label="严格碎片与过载指标前端复核" style={STYLES.root}>
      <div style={STYLES.header}>
        <div style={STYLES.titleRow}>
          <h3 style={STYLES.title}>严格碎片与过载复核</h3>
          <span style={STYLES.tag}>前端二次验证</span>
        </div>
        <p style={STYLES.subtitle}>
          按轨迹相邻时刻差与最高优先级队首需求重算，区分真实碎片、容量过载与伴随受限。
        </p>
      </div>

      <div style={STYLES.legend} aria-label="指标颜色与纹理图例">
        <span style={STYLES.legendItem}>
          <Swatch kind="strict" />
          严格碎片
        </span>
        <span style={STYLES.legendItem}>
          <Swatch kind="shortage" />
          缺总容量
        </span>
        <span style={STYLES.legendItem}>
          <Swatch kind="side" />
          伴随受限
        </span>
        <span style={STYLES.legendItem}>
          <Swatch kind="legacy" />
          旧口径卡秒
        </span>
      </div>

      <div style={STYLES.list}>
        {report.items.map((item) => {
          const badge = statusBadge(item)
          const breakdown = run.results[item.policy].blocking
          const strictTimePct = pct(item.strictFragSec, report.maxSpanSec)
          const shortageTimePct = pct(item.shortageSec, report.maxSpanSec)
          const sideTimePct = pct(item.sideConstraintSec, report.maxSpanSec)
          const strictGpuPct = pct(item.strictFragGpuSec, report.maxGpuSec)
          const legacyGpuPct = pct(item.legacySummaryGpuSec, report.maxGpuSec)
          const hasLegacyDiff = Math.abs(item.legacyDeltaGpuSec) > 1e-6
          const hasRecheckDrift = Math.abs(item.recheckDriftGpuSec) > 1e-3

          return (
            <article
              key={item.policy}
              style={STYLES.card}
              aria-label={`${labels[item.policy]} 策略复核`}
            >
              <div style={STYLES.cardHead}>
                <span style={STYLES.policyName}>{labels[item.policy]}</span>
                <span style={badge.style}>{badge.text}</span>
              </div>

              {!item.hasTrace ? (
                <>
                  <div role="status" style={STYLES.noTraceBox}>
                    {item.errorMessage ? `轨迹解析失败：${item.errorMessage}` : item.traceMessage}
                  </div>
                  <div style={STYLES.metricBox}>
                    <span style={STYLES.metricLabel}>
                      <Swatch kind="legacy" />
                      摘要旧口径碎片卡秒（未拆分）
                    </span>
                    <span style={STYLES.metricValue}>{num(item.legacySummaryGpuSec)} 卡·秒</span>
                    <span style={STYLES.metricSub}>缺少轨迹事件，无法定位首区间证据与过载占比</span>
                  </div>
                </>
              ) : (
                <>
                  {breakdown && breakdown.side_seconds > 0 && (
                    <div style={STYLES.metricSub}>
                      伴随约束 · CPU {breakdown.cpu_seconds}s / 内存 {breakdown.memory_seconds}s /
                      并发 {breakdown.concurrency_seconds}s / 混合 {breakdown.mixed_seconds}s
                    </div>
                  )}
                  <div style={STYLES.barSection}>
                    <div style={STYLES.barLabelRow}>
                      <span>队首阻塞时长构成</span>
                      <span>
                        阻塞 {num(item.totalBlockedSec)} s / 基准 {num(report.maxSpanSec)} s
                      </span>
                    </div>
                    <div
                      role="img"
                      aria-label={`${labels[item.policy]} 队首阻塞时长构成：严格碎片 ${num(item.strictFragSec)} 秒，缺总 GPU 容量 ${num(item.shortageSec)} 秒，伴随条件受限 ${num(item.sideConstraintSec)} 秒，总对比基准 ${num(report.maxSpanSec)} 秒`}
                      title={`严格碎片 ${num(item.strictFragSec)} s | 缺总容量 ${num(item.shortageSec)} s | 伴随受限 ${num(item.sideConstraintSec)} s`}
                      style={STYLES.track}
                    >
                      {item.strictFragSec > 0 && (
                        <div
                          style={{
                            width: `${strictTimePct}%`,
                            minWidth: 4,
                            height: '100%',
                            background: SWATCH_PATTERN.strict,
                          }}
                        />
                      )}
                      {item.shortageSec > 0 && (
                        <div
                          style={{
                            width: `${shortageTimePct}%`,
                            minWidth: 4,
                            height: '100%',
                            background: SWATCH_PATTERN.shortage,
                          }}
                        />
                      )}
                      {item.sideConstraintSec > 0 && (
                        <div
                          style={{
                            width: `${sideTimePct}%`,
                            minWidth: 4,
                            height: '100%',
                            background: SWATCH_PATTERN.side,
                          }}
                        />
                      )}
                    </div>
                  </div>

                  <div style={STYLES.barSection}>
                    <div style={STYLES.barLabelRow}>
                      <span>严格 vs 旧口径卡秒</span>
                      <span>
                        {num(item.strictFragGpuSec)} / {num(item.legacySummaryGpuSec)} 卡·秒
                      </span>
                    </div>
                    <div
                      role="img"
                      aria-label={`${labels[item.policy]} 碎片卡秒对比：严格碎片 ${num(item.strictFragGpuSec)} 卡·秒，旧口径摘要 ${num(item.legacySummaryGpuSec)} 卡·秒，差值 ${num(item.legacyDeltaGpuSec)} 卡·秒`}
                      style={{ display: 'flex', flexDirection: 'column', gap: 3 }}
                    >
                      <div
                        style={STYLES.miniTrack}
                        title={`严格碎片：${num(item.strictFragGpuSec)} 卡·秒`}
                      >
                        {item.strictFragGpuSec > 0 && (
                          <div
                            style={{
                              width: `${strictGpuPct}%`,
                              minWidth: 4,
                              height: '100%',
                              background: SWATCH_PATTERN.strict,
                            }}
                          />
                        )}
                      </div>
                      <div
                        style={STYLES.miniTrack}
                        title={`旧口径摘要：${num(item.legacySummaryGpuSec)} 卡·秒`}
                      >
                        {item.legacySummaryGpuSec > 0 && (
                          <div
                            style={{
                              width: `${legacyGpuPct}%`,
                              minWidth: 4,
                              height: '100%',
                              background: SWATCH_PATTERN.legacy,
                            }}
                          />
                        )}
                      </div>
                    </div>
                  </div>

                  <div style={STYLES.grid}>
                    <div style={STYLES.metricBox}>
                      <span style={STYLES.metricLabel}>
                        <Swatch kind="strict" />
                        单机严格碎片
                      </span>
                      <span style={STYLES.metricValue}>{num(item.strictFragGpuSec)} 卡·秒</span>
                      <span style={STYLES.metricSub}>
                        持续 {num(item.strictFragSec)} s（总量足且单机不足）
                      </span>
                    </div>

                    <div style={STYLES.metricBox}>
                      <span style={STYLES.metricLabel}>
                        <Swatch kind="shortage" />
                        缺总 GPU 容量
                      </span>
                      <span style={STYLES.metricValue}>{num(item.shortageSec)} s</span>
                      <span style={STYLES.metricSub}>全局空卡低于队首需求</span>
                    </div>

                    <div style={STYLES.metricBox}>
                      <span style={STYLES.metricLabel}>
                        <Swatch kind="side" />
                        伴随条件受限
                      </span>
                      <span style={STYLES.metricValue}>{num(item.sideConstraintSec)} s</span>
                      <span style={STYLES.metricSub}>单机 GPU 可容纳但仍等待</span>
                    </div>

                    <div style={STYLES.metricBox}>
                      <span style={STYLES.metricLabel}>
                        <Swatch kind="legacy" />
                        旧口径卡秒
                      </span>
                      <span style={STYLES.metricValue}>{num(item.legacySummaryGpuSec)} 卡·秒</span>
                      <span style={STYLES.metricSub}>
                        {hasLegacyDiff
                          ? `较严格口径${item.legacyDeltaGpuSec > 0 ? '多计' : '少计'} ${num(Math.abs(item.legacyDeltaGpuSec))}`
                          : '与严格口径一致'}
                      </span>
                    </div>
                  </div>

                  {(hasLegacyDiff || hasRecheckDrift) && (
                    <div style={STYLES.diffBox}>
                      {hasLegacyDiff && (
                        <div>
                          口径差异：旧口径对过载期计入 {num(item.overloadLegacyGpuSec)}{' '}
                          卡·秒，伴随受限期计入 {num(item.sideLegacyGpuSec)} 卡·秒。
                        </div>
                      )}
                      {hasRecheckDrift && (
                        <div>
                          复算核对：轨迹旧口径 {num(item.legacyFrameGpuSec)} 卡·秒，与摘要相差{' '}
                          {num(item.recheckDriftGpuSec)} 卡·秒。
                        </div>
                      )}
                    </div>
                  )}

                  <div style={STYLES.evidenceBox}>
                    <span style={{ color: COLORS.text, fontWeight: 600 }}>首个区间证据</span>
                    {!item.firstStrict && !item.firstShortage && !item.firstSide ? (
                      <span>全程无队首等待阻塞区间。</span>
                    ) : (
                      <>
                        {item.firstStrict && (
                          <div style={STYLES.evidenceRow}>
                            <span style={{ color: '#fcd34d' }}>
                              严格碎片：{num(item.firstStrict.start)} s →{' '}
                              {num(item.firstStrict.end)} s
                            </span>
                            <span>
                              队首 J{item.firstStrict.jobId} 需 {item.firstStrict.need} 卡，全局空{' '}
                              {item.firstStrict.sumFree} 卡，单机最大 {item.firstStrict.maxFree} 卡
                            </span>
                          </div>
                        )}
                        {item.firstShortage && (
                          <div style={STYLES.evidenceRow}>
                            <span style={{ color: '#fca5a5' }}>
                              缺总容量：{num(item.firstShortage.start)} s →{' '}
                              {num(item.firstShortage.end)} s
                            </span>
                            <span>
                              队首 J{item.firstShortage.jobId} 需 {item.firstShortage.need}{' '}
                              卡，全局仅余 {item.firstShortage.sumFree} 卡
                            </span>
                          </div>
                        )}
                        {item.firstSide && (
                          <div style={STYLES.evidenceRow}>
                            <span style={{ color: '#93c5fd' }}>
                              伴随受限：{num(item.firstSide.start)} s → {num(item.firstSide.end)} s
                            </span>
                            <span>
                              队首 J{item.firstSide.jobId} 需 {item.firstSide.need} 卡，单机最大{' '}
                              {item.firstSide.maxFree} 卡
                              {item.firstSide.sideReason ? `（${item.firstSide.sideReason}）` : ''}
                            </span>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </>
              )}
            </article>
          )
        })}
      </div>

      <div style={STYLES.footerNote}>
        严格碎片仅在 sum(free) ≥ 队首需求且 max(free) &lt; 队首需求时按 sum(free)×dt
        累计；旧口径按各节点 free &lt; 需求累加。
      </div>
    </section>
  )
}
