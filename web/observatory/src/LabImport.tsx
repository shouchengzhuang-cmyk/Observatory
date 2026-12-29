import React, { useMemo, useRef, useState } from 'react'

const MAX_FILE_BYTES = 16 * 1024 * 1024
const EXPECTED_CONTRACT_VERSION = 'gpu-scheduler-lab.result/v1'
const EXPECTED_EVIDENCE_KIND = 'SIMULATED'

type MetricCategory =
  'core' | 'utilization' | 'latency' | 'fairness' | 'topology' | 'resilience' | 'extra'

type MetricFormat = 'percent' | 'integer' | 'decimal' | 'time'
type BetterDirection = 'higher' | 'lower' | 'neutral'

interface MetricSpec {
  key: string
  label: string
  category: Exclude<MetricCategory, 'core' | 'extra'>
  format: MetricFormat
  better: BetterDirection
  unit?: string
}

interface NormalizedStrategy {
  id: string
  index: number
  scheduler: string
  displayName: string
  color: string
  elapsedSeconds: number
  numericMetrics: Record<string, number>
  nonNumericMetricKeys: string[]
  rawMetricKeyCount: number
  jobCount: number
  traceProvided: boolean
  traceCount: number | null
}

interface ValidatedPayload {
  contractVersion: string
  evidenceKind: string
  limitations: string[]
  strategies: NormalizedStrategy[]
  extraTopMeta: Array<{ key: string; value: string }>
}

interface EvidenceGap {
  id: string
  severity: 'warn' | 'info'
  title: string
  detail: string
}

type ImportState =
  | { status: 'idle' }
  | { status: 'reading'; fileName: string; fileSize: number }
  | { status: 'error'; fileName: string; fileSize: number; reasons: string[] }
  | {
      status: 'loaded'
      fileName: string
      fileSize: number
      loadedAt: string
      payload: ValidatedPayload
    }

const SERIES_PALETTE: readonly string[] = [
  '#2dd4bf',
  '#38bdf8',
  '#f59e0b',
  '#a78bfa',
  '#34d399',
  '#fb923c',
  '#67e8f9',
  '#f472b6',
]

const CORE_METRIC_KEYS: readonly string[] = [
  'average_gpu_utilization',
  'gpu_memory_utilization',
  'gpu_fragmentation_ratio',
  'completion_rate',
  'average_turnaround_time',
  'p95_turnaround_time',
  'average_waiting_time',
  'jains_fairness_index',
  'sla_violation_rate',
  'preemption_overhead_ratio',
]

const METRIC_SPECS: readonly MetricSpec[] = [
  {
    key: 'average_gpu_utilization',
    label: '平均 GPU 利用率',
    category: 'utilization',
    format: 'percent',
    better: 'higher',
  },
  {
    key: 'peak_gpu_utilization',
    label: '峰值 GPU 利用率',
    category: 'utilization',
    format: 'percent',
    better: 'neutral',
  },
  {
    key: 'gpu_memory_utilization',
    label: '显存利用率',
    category: 'utilization',
    format: 'percent',
    better: 'higher',
  },
  {
    key: 'node_utilization',
    label: '节点利用率',
    category: 'utilization',
    format: 'percent',
    better: 'higher',
  },
  {
    key: 'gpu_fragmentation_ratio',
    label: 'GPU 碎片率',
    category: 'utilization',
    format: 'percent',
    better: 'lower',
  },
  {
    key: 'gpu_memory_fragmentation',
    label: '显存碎片率',
    category: 'utilization',
    format: 'percent',
    better: 'lower',
  },
  {
    key: 'gpu_count_fragmentation',
    label: 'GPU 数量碎片',
    category: 'utilization',
    format: 'decimal',
    better: 'lower',
  },

  {
    key: 'completion_rate',
    label: '作业完成率',
    category: 'latency',
    format: 'percent',
    better: 'higher',
  },
  {
    key: 'average_turnaround_time',
    label: '平均周转时间',
    category: 'latency',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'p95_turnaround_time',
    label: 'P95 周转时间',
    category: 'latency',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'average_waiting_time',
    label: '平均等待时间',
    category: 'latency',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'median_waiting_time',
    label: '中位等待时间',
    category: 'latency',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'p95_waiting_time',
    label: 'P95 等待时间',
    category: 'latency',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'average_queue_wait_time',
    label: '平均排队等待',
    category: 'latency',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'queue_wait_time',
    label: '累计排队等待',
    category: 'latency',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'average_admission_wait_time',
    label: '平均准入等待',
    category: 'latency',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'admission_wait_time',
    label: '累计准入等待',
    category: 'latency',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'simulation_horizon',
    label: '仿真时间跨度',
    category: 'latency',
    format: 'time',
    better: 'neutral',
  },

  {
    key: 'jains_fairness_index',
    label: 'Jain 公平指数',
    category: 'fairness',
    format: 'decimal',
    better: 'higher',
  },
  {
    key: 'queue_service_jains_index',
    label: '队列服务公平指数',
    category: 'fairness',
    format: 'decimal',
    better: 'higher',
  },
  {
    key: 'sla_violation_rate',
    label: 'SLA 违约率',
    category: 'fairness',
    format: 'percent',
    better: 'lower',
  },
  {
    key: 'sla_violation_count',
    label: 'SLA 违约次数',
    category: 'fairness',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'sla_job_count',
    label: 'SLA 约束作业数',
    category: 'fairness',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'preemption_overhead_ratio',
    label: '抢占开销占比',
    category: 'fairness',
    format: 'percent',
    better: 'lower',
  },
  {
    key: 'preemption_count',
    label: '抢占次数',
    category: 'fairness',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'average_preemptions_per_job',
    label: '作业均抢占次数',
    category: 'fairness',
    format: 'decimal',
    better: 'lower',
  },
  {
    key: 'starvation_count',
    label: '饥饿作业数',
    category: 'fairness',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'rejected_job_count',
    label: '拒绝作业数',
    category: 'fairness',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'failed_placement_attempt_count',
    label: '放置失败次数',
    category: 'fairness',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'guarantee_satisfaction_variance',
    label: '保障满足方差',
    category: 'fairness',
    format: 'decimal',
    better: 'lower',
  },
  {
    key: 'wasted_productive_gpu_time',
    label: '浪费有效 GPU 时长',
    category: 'fairness',
    format: 'time',
    better: 'lower',
  },

  {
    key: 'average_topology_distance',
    label: '平均拓扑距离',
    category: 'topology',
    format: 'decimal',
    better: 'lower',
  },
  {
    key: 'topology_requirement_violation_count',
    label: '拓扑违规次数',
    category: 'topology',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'same_node_gang_placement_count',
    label: '同节点集合放置数',
    category: 'topology',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'same_rack_gang_placement_count',
    label: '同机架集合放置数',
    category: 'topology',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'cross_node_gang_placement_count',
    label: '跨节点集合放置数',
    category: 'topology',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'cross_rack_gang_placement_count',
    label: '跨机架集合放置数',
    category: 'topology',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'cross_zone_gang_placement_count',
    label: '跨可用区集合放置数',
    category: 'topology',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'elastic_job_count',
    label: '弹性作业数',
    category: 'topology',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'elastic_scale_up_count',
    label: '弹性扩容次数',
    category: 'topology',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'elastic_scale_down_count',
    label: '弹性缩容次数',
    category: 'topology',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'elastic_work_completed',
    label: '弹性完成工作量',
    category: 'topology',
    format: 'decimal',
    better: 'higher',
  },
  {
    key: 'average_allocated_replicas',
    label: '平均分配副本数',
    category: 'topology',
    format: 'decimal',
    better: 'neutral',
  },
  {
    key: 'resize_churn_count',
    label: '扩缩抖动次数',
    category: 'topology',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'time_at_or_above_preferred',
    label: '达标偏好副本时长',
    category: 'topology',
    format: 'time',
    better: 'higher',
  },
  {
    key: 'time_below_preferred',
    label: '低于偏好副本时长',
    category: 'topology',
    format: 'time',
    better: 'lower',
  },

  {
    key: 'total_jobs',
    label: '总作业数',
    category: 'resilience',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'submitted_job_count',
    label: '提交作业数',
    category: 'resilience',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'admitted_job_count',
    label: '准入作业数',
    category: 'resilience',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'completed_jobs',
    label: '完成作业数',
    category: 'resilience',
    format: 'integer',
    better: 'higher',
  },
  {
    key: 'scheduling_attempt_count',
    label: '调度尝试次数',
    category: 'resilience',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'busy_gpu_time',
    label: '繁忙 GPU 时长',
    category: 'resilience',
    format: 'time',
    better: 'neutral',
  },
  {
    key: 'idle_gpu_time',
    label: '空闲 GPU 时长',
    category: 'resilience',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'stable_gpu_time',
    label: '稳定 GPU 时长',
    category: 'resilience',
    format: 'time',
    better: 'neutral',
  },
  {
    key: 'revocable_gpu_time',
    label: '可回收 GPU 时长',
    category: 'resilience',
    format: 'time',
    better: 'neutral',
  },
  {
    key: 'capacity_revoke_count',
    label: '容量回收次数',
    category: 'resilience',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'capacity_return_count',
    label: '容量归还次数',
    category: 'resilience',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'jobs_affected_by_capacity_loss',
    label: '受缩容影响作业数',
    category: 'resilience',
    format: 'integer',
    better: 'lower',
  },
  {
    key: 'node_failure_count',
    label: '节点故障次数',
    category: 'resilience',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'node_drain_count',
    label: '节点排空次数',
    category: 'resilience',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'node_join_count',
    label: '节点加入次数',
    category: 'resilience',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'recovery_count',
    label: '恢复次数',
    category: 'resilience',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'recovery_overhead',
    label: '恢复开销时长',
    category: 'resilience',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'resumed_job_count',
    label: '续跑作业数',
    category: 'resilience',
    format: 'integer',
    better: 'neutral',
  },
  {
    key: 'total_checkpoint_overhead',
    label: '检查点累计开销',
    category: 'resilience',
    format: 'time',
    better: 'lower',
  },
  {
    key: 'total_restart_overhead',
    label: '重启累计开销',
    category: 'resilience',
    format: 'time',
    better: 'lower',
  },
]

const METRIC_SPEC_MAP: Record<string, MetricSpec> = Object.fromEntries(
  METRIC_SPECS.map((spec) => [spec.key, spec]),
)

const CATEGORY_TABS: ReadonlyArray<{ id: MetricCategory; label: string }> = [
  { id: 'core', label: '核心对比' },
  { id: 'utilization', label: '利用与碎片' },
  { id: 'latency', label: '完成与时延' },
  { id: 'fairness', label: '公平与 SLA' },
  { id: 'topology', label: '拓扑与弹性' },
  { id: 'resilience', label: '容错与工时' },
  { id: 'extra', label: '扩展指标' },
]

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function normalizeZero(n: number): number {
  return Object.is(n, -0) || n === 0 ? 0 : n
}

function formatMetricValue(value: number | null, format: MetricFormat): string {
  if (value === null || !Number.isFinite(value)) {
    return '—'
  }
  const clean = normalizeZero(value)
  if (format === 'percent') {
    const pct = clean * 100
    if (pct !== 0 && Math.abs(pct) < 0.05) {
      return `${pct.toFixed(3)}%`
    }
    return `${pct.toFixed(1)}%`
  }
  if (format === 'integer') {
    if (Number.isInteger(clean)) {
      return clean.toLocaleString('zh-CN')
    }
    return clean.toFixed(2)
  }
  if (format === 'time') {
    if (clean === 0) {
      return '0'
    }
    if (Math.abs(clean) < 0.01) {
      return clean.toFixed(4)
    }
    if (Math.abs(clean) >= 1000) {
      return clean.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
    }
    return Number(clean.toFixed(2)).toString()
  }
  if (clean === 0) {
    return '0'
  }
  if (Math.abs(clean) < 0.001) {
    return clean.toExponential(2)
  }
  return Number(clean.toFixed(4)).toString()
}

function formatElapsedSeconds(seconds: number): string {
  const clean = normalizeZero(seconds)
  if (clean === 0) {
    return '0.000 s'
  }
  if (clean < 0.001) {
    return `${(clean * 1000).toFixed(3)} ms (${clean.toFixed(6)} s)`
  }
  if (clean < 1) {
    return `${(clean * 1000).toFixed(1)} ms (${clean.toFixed(4)} s)`
  }
  return `${clean.toFixed(3)} s`
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result)
      } else {
        reject(new Error('文件读取结果不是有效文本。'))
      }
    }
    reader.onerror = () => {
      reject(new Error('本地文件读取失败，请确认文件可读后重试。'))
    }
    reader.readAsText(file, 'utf-8')
  })
}

function validateContract(
  raw: unknown,
): { ok: true; payload: ValidatedPayload } | { ok: false; reasons: string[] } {
  const reasons: string[] = []

  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ['根结构必须为 JSON 对象（object），当前内容不符合 result/v1 契约。'],
    }
  }

  const contractVersion = raw.contract_version
  if (contractVersion !== EXPECTED_CONTRACT_VERSION) {
    reasons.push(
      `contract_version 校验失败：期望 "${EXPECTED_CONTRACT_VERSION}"，实际为 ${
        contractVersion === undefined ? '缺失' : JSON.stringify(contractVersion)
      }。`,
    )
  }

  const evidenceKind = raw.evidence_kind
  if (evidenceKind !== EXPECTED_EVIDENCE_KIND) {
    reasons.push(
      `evidence_kind 门禁拒绝：本导入台仅接受严格仿真来源 "${EXPECTED_EVIDENCE_KIND}"，实际为 ${
        evidenceKind === undefined ? '缺失' : JSON.stringify(evidenceKind)
      }。`,
    )
  }

  const rawLimitations = raw.limitations
  const limitations: string[] = []
  if (!Array.isArray(rawLimitations) || rawLimitations.length < 1) {
    reasons.push('limitations 必须为至少包含 1 条非空声明的字符串数组。')
  } else {
    rawLimitations.forEach((item, idx) => {
      if (typeof item !== 'string' || item.trim().length < 1) {
        reasons.push(`limitations[${idx}] 必须为非空字符串。`)
      } else {
        limitations.push(item.trim())
      }
    })
  }

  const rawResults = raw.results
  const strategies: NormalizedStrategy[] = []
  if (!Array.isArray(rawResults)) {
    reasons.push('results 必须为数组（array）。')
  } else {
    const nameCounts: Record<string, number> = {}
    rawResults.forEach((entry, idx) => {
      if (!isPlainObject(entry)) {
        reasons.push(`results[${idx}] 必须为对象。`)
        return
      }

      const scheduler = entry.scheduler
      if (typeof scheduler !== 'string' || scheduler.trim().length < 1) {
        reasons.push(`results[${idx}].scheduler 必须为非空字符串。`)
      }

      const elapsed = entry.elapsed_seconds
      if (typeof elapsed !== 'number' || !Number.isFinite(elapsed) || elapsed < 0) {
        reasons.push(
          `results[${idx}].elapsed_seconds 必须为 >= 0 的有限数值，实际为 ${
            elapsed === undefined ? '缺失' : JSON.stringify(elapsed)
          }。`,
        )
      }

      const metrics = entry.metrics
      if (!isPlainObject(metrics)) {
        reasons.push(`results[${idx}].metrics 必须为对象。`)
      }

      const jobs = entry.jobs
      if (!Array.isArray(jobs)) {
        reasons.push(`results[${idx}].jobs 必须为对象数组。`)
      } else {
        for (let j = 0; j < jobs.length; j += 1) {
          if (!isPlainObject(jobs[j])) {
            reasons.push(`results[${idx}].jobs[${j}] 必须为对象。`)
            break
          }
        }
      }

      const hasTrace = hasOwn(entry, 'trace') && entry.trace !== undefined
      let traceCount: number | null = null
      if (hasTrace) {
        const trace = entry.trace
        if (!Array.isArray(trace)) {
          reasons.push(`results[${idx}].trace 若提供则必须为对象数组。`)
        } else {
          let traceValid = true
          for (let t = 0; t < trace.length; t += 1) {
            if (!isPlainObject(trace[t])) {
              reasons.push(`results[${idx}].trace[${t}] 必须为对象。`)
              traceValid = false
              break
            }
          }
          if (traceValid) {
            traceCount = trace.length
          }
        }
      }

      if (
        typeof scheduler === 'string' &&
        scheduler.trim().length >= 1 &&
        typeof elapsed === 'number' &&
        Number.isFinite(elapsed) &&
        elapsed >= 0 &&
        isPlainObject(metrics) &&
        Array.isArray(jobs)
      ) {
        const cleanName = scheduler.trim()
        const prevCount = nameCounts[cleanName] ?? 0
        const seq = prevCount + 1
        nameCounts[cleanName] = seq

        const numericMetrics: Record<string, number> = {}
        const nonNumericMetricKeys: string[] = []
        const metricKeys = Object.keys(metrics)
        for (let k = 0; k < metricKeys.length; k += 1) {
          const mKey = metricKeys[k]
          if (mKey === undefined) {
            continue
          }
          const val = metrics[mKey]
          if (typeof val === 'number' && Number.isFinite(val)) {
            numericMetrics[mKey] = val
          } else {
            nonNumericMetricKeys.push(mKey)
          }
        }

        const color = SERIES_PALETTE[idx % SERIES_PALETTE.length] ?? '#2dd4bf'
        strategies.push({
          id: `${cleanName}__${idx}`,
          index: idx,
          scheduler: cleanName,
          displayName: seq > 1 ? `${cleanName} (#${seq})` : cleanName,
          color,
          elapsedSeconds: elapsed,
          numericMetrics,
          nonNumericMetricKeys,
          rawMetricKeyCount: metricKeys.length,
          jobCount: jobs.length,
          traceProvided: hasTrace,
          traceCount,
        })
      }
    })
  }

  if (reasons.length > 0) {
    return { ok: false, reasons: reasons.slice(0, 12) }
  }

  const reservedTopKeys = new Set(['contract_version', 'evidence_kind', 'limitations', 'results'])
  const extraTopMeta: Array<{ key: string; value: string }> = []
  for (const key of Object.keys(raw)) {
    if (reservedTopKeys.has(key)) {
      continue
    }
    const v = raw[key]
    if (typeof v === 'string' && v.trim().length > 0) {
      extraTopMeta.push({ key, value: v.trim().slice(0, 64) })
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      extraTopMeta.push({ key, value: String(v) })
    } else if (typeof v === 'boolean') {
      extraTopMeta.push({ key, value: v ? 'true' : 'false' })
    }
  }

  return {
    ok: true,
    payload: {
      contractVersion: EXPECTED_CONTRACT_VERSION,
      evidenceKind: EXPECTED_EVIDENCE_KIND,
      limitations,
      strategies,
      extraTopMeta: extraTopMeta.slice(0, 6),
    },
  }
}

function analyzeEvidenceGaps(payload: ValidatedPayload): EvidenceGap[] {
  const gaps: EvidenceGap[] = []
  const { strategies } = payload

  if (strategies.length === 0) {
    gaps.push({
      id: 'no-strategies',
      severity: 'warn',
      title: '结果集为空（0 条策略记录）',
      detail: '契约结构有效，但 results 数组不包含任何调度策略记录，无法生成指标对比。',
    })
    return gaps
  }

  if (strategies.length === 1) {
    const only = strategies[0]
    gaps.push({
      id: 'single-strategy',
      severity: 'info',
      title: '单策略样本，缺少多策略基线对照',
      detail: `当前仅导入 "${only ? only.displayName : '未知策略'}" 1 条记录，可核查单策略指标，但尚不能形成多策略优劣结论。`,
    })
  }

  const missingTrace = strategies.filter((s) => !s.traceProvided)
  const emptyTrace = strategies.filter((s) => s.traceProvided && s.traceCount === 0)
  if (missingTrace.length > 0) {
    gaps.push({
      id: 'trace-missing',
      severity: 'warn',
      title: `轨迹证据缺失（${missingTrace.length}/${strategies.length} 策略未附带 trace）`,
      detail: `涉及策略：${missingTrace.map((s) => s.displayName).join('、')}。缺少事件级轨迹时，仅能核对聚合指标，无法复核调度时序细节。`,
    })
  }
  if (emptyTrace.length > 0) {
    gaps.push({
      id: 'trace-empty',
      severity: 'info',
      title: `空轨迹数组（${emptyTrace.length}/${strategies.length} 策略 trace 为空）`,
      detail: `涉及策略：${emptyTrace.map((s) => s.displayName).join('、')}。`,
    })
  }

  const emptyJobs = strategies.filter((s) => s.jobCount === 0)
  if (emptyJobs.length > 0) {
    gaps.push({
      id: 'jobs-empty',
      severity: 'warn',
      title: `作业明细缺失（${emptyJobs.length}/${strategies.length} 策略 jobs 为空）`,
      detail: `涉及策略：${emptyJobs.map((s) => s.displayName).join('、')}。`,
    })
  }

  const jobCountMismatch = strategies.filter((s) => {
    const totalJobs = s.numericMetrics.total_jobs
    return totalJobs !== undefined && Math.round(totalJobs) !== s.jobCount
  })
  if (jobCountMismatch.length > 0) {
    gaps.push({
      id: 'jobs-mismatch',
      severity: 'warn',
      title: '作业数组长度与 metrics.total_jobs 不一致',
      detail: jobCountMismatch
        .map(
          (s) =>
            `${s.displayName}（jobs=${s.jobCount}, total_jobs=${s.numericMetrics.total_jobs}）`,
        )
        .join('；'),
    })
  }

  const missingCoreByKey: string[] = []
  for (const key of CORE_METRIC_KEYS) {
    const absent = strategies.filter((s) => !hasOwn(s.numericMetrics, key))
    if (absent.length > 0) {
      const spec = METRIC_SPEC_MAP[key]
      const label = spec ? `${spec.label}(${key})` : key
      missingCoreByKey.push(`${label} 缺 ${absent.length} 项`)
    }
  }
  if (missingCoreByKey.length > 0) {
    gaps.push({
      id: 'core-metrics-missing',
      severity: 'warn',
      title: `核心指标存在缺失（共 ${missingCoreByKey.length} 个指标，已保留空值不填零）`,
      detail: `${missingCoreByKey.slice(0, 6).join('；')}${
        missingCoreByKey.length > 6 ? ` 等 ${missingCoreByKey.length} 项` : ''
      }。`,
    })
  }

  const nonNumericList = strategies.filter((s) => s.nonNumericMetricKeys.length > 0)
  if (nonNumericList.length > 0) {
    gaps.push({
      id: 'non-numeric-metrics',
      severity: 'warn',
      title: '检测到非有限数值指标，已按未知处理（未填零）',
      detail: nonNumericList
        .map(
          (s) =>
            `${s.displayName}：${s.nonNumericMetricKeys.slice(0, 4).join(', ')}${
              s.nonNumericMetricKeys.length > 4 ? ` 等 ${s.nonNumericMetricKeys.length} 项` : ''
            }`,
        )
        .join('；'),
    })
  }

  if (strategies.length >= 2) {
    const allObserved = new Set<string>()
    strategies.forEach((s) => {
      Object.keys(s.numericMetrics).forEach((k) => allObserved.add(k))
    })
    const partialKeys: string[] = []
    allObserved.forEach((k) => {
      const presentCount = strategies.filter((s) => hasOwn(s.numericMetrics, k)).length
      if (presentCount > 0 && presentCount < strategies.length) {
        partialKeys.push(k)
      }
    })
    if (partialKeys.length > 0) {
      gaps.push({
        id: 'asymmetric-metrics',
        severity: 'warn',
        title: `跨策略指标口径不齐（${partialKeys.length} 项仅部分策略上报）`,
        detail: `部分缺失字段：${partialKeys.slice(0, 6).join('、')}${
          partialKeys.length > 6 ? ` 等 ${partialKeys.length} 项` : ''
        }。缺失策略均显示为“—”。`,
      })
    }
  }

  const smallSampleStrategies = strategies.filter((s) => {
    const totalJobs = s.numericMetrics.total_jobs
    const count = totalJobs !== undefined ? totalJobs : s.jobCount
    return count > 0 && count < 5
  })
  if (smallSampleStrategies.length > 0) {
    gaps.push({
      id: 'small-sample',
      severity: 'info',
      title: '小样本仿真提示（作业数 < 5）',
      detail: `涉及策略：${smallSampleStrategies
        .map((s) => `${s.displayName}(${s.numericMetrics.total_jobs ?? s.jobCount} 作业)`)
        .join('、')}。极小作业规模下 P95、公平指数与碎片率方差较高。`,
    })
  }

  const allZeroSlaJobs = strategies.every((s) => s.numericMetrics.sla_job_count === 0)
  if (allZeroSlaJobs && strategies.some((s) => hasOwn(s.numericMetrics, 'sla_violation_rate'))) {
    gaps.push({
      id: 'zero-sla-coverage',
      severity: 'info',
      title: 'SLA 场景未覆盖（sla_job_count = 0）',
      detail:
        '所有策略的 SLA 作业数均为 0，因此 SLA 违约率为 0% 反映无 SLA 负载，而非 SLA 调度能力验证通过。',
    })
  }

  return gaps
}

function getBestValue(values: Array<number | null>, better: BetterDirection): number | null {
  if (better === 'neutral') {
    return null
  }
  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v))
  if (valid.length < 2) {
    return null
  }
  const minVal = valid.reduce((acc, v) => (v < acc ? v : acc), valid[0] ?? 0)
  const maxVal = valid.reduce((acc, v) => (v > acc ? v : acc), valid[0] ?? 0)
  if (Math.abs(maxVal - minVal) < 1e-12) {
    return null
  }
  return better === 'higher' ? maxVal : minVal
}

function directionBadge(better: BetterDirection): string {
  if (better === 'higher') {
    return '↑ 越高越优'
  }
  if (better === 'lower') {
    return '↓ 越低越优'
  }
  return '· 参考口径'
}

const STYLES = `
.li-root {
  width: 100%;
  max-width: 900px;
  margin: 0 auto;
  color: #dbe9f6;
  background: linear-gradient(180deg, #07121f 0%, #091829 100%);
  border: 1px solid rgba(45, 212, 191, 0.22);
  border-radius: 10px;
  padding: 16px 18px 18px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  line-height: 1.5;
  box-sizing: border-box;
  box-shadow: 0 12px 32px rgba(2, 8, 16, 0.55), inset 0 1px 0 rgba(94, 234, 212, 0.08);
}
.li-root *, .li-root *::before, .li-root *::after {
  box-sizing: border-box;
}
.li-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
  font-variant-numeric: tabular-nums;
}
.li-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 12px;
  border-bottom: 1px solid rgba(45, 212, 191, 0.16);
}
.li-title-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.li-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.li-title-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #2dd4bf;
  box-shadow: 0 0 8px rgba(45, 212, 191, 0.85);
  flex-shrink: 0;
}
.li-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: #f0f9ff;
  letter-spacing: 0.02em;
}
.li-subtitle {
  margin: 0;
  font-size: 11.5px;
  color: #82a3bf;
}
.li-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.li-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid rgba(45, 212, 191, 0.28);
  background: rgba(20, 184, 166, 0.1);
  color: #5eead4;
}
.li-badge-amber {
  border-color: rgba(245, 158, 11, 0.35);
  background: rgba(245, 158, 11, 0.12);
  color: #fcd34d;
}
.li-badge-slate {
  border-color: rgba(148, 163, 184, 0.24);
  background: rgba(15, 33, 54, 0.8);
  color: #9bb5cc;
}
.li-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.li-btn {
  appearance: none;
  border: 1px solid rgba(45, 212, 191, 0.42);
  background: rgba(20, 184, 166, 0.14);
  color: #99f6e4;
  padding: 6px 12px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
.li-btn:hover {
  background: rgba(20, 184, 166, 0.25);
  border-color: #2dd4bf;
  color: #f0fdfa;
}
.li-btn-ghost {
  border-color: rgba(148, 163, 184, 0.25);
  background: rgba(15, 33, 54, 0.65);
  color: #9bb5cc;
}
.li-btn-ghost:hover {
  border-color: rgba(148, 163, 184, 0.5);
  background: rgba(25, 48, 76, 0.85);
  color: #e2eef8;
}
.li-file-input {
  display: none;
}
.li-dropzone {
  margin-top: 14px;
  padding: 26px 20px;
  border: 1px dashed rgba(45, 212, 191, 0.36);
  border-radius: 8px;
  background: radial-gradient(circle at 50% 0%, rgba(20, 184, 166, 0.08), rgba(10, 24, 41, 0.85) 70%);
  text-align: center;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.li-dropzone:hover, .li-dropzone-active {
  border-color: #2dd4bf;
  background: radial-gradient(circle at 50% 0%, rgba(45, 212, 191, 0.16), rgba(11, 28, 48, 0.92) 70%);
}
.li-drop-icon {
  width: 34px;
  height: 34px;
  margin: 0 auto 8px;
  color: #2dd4bf;
}
.li-drop-title {
  margin: 0 0 4px;
  font-size: 13.5px;
  font-weight: 600;
  color: #e6f4ff;
}
.li-drop-desc {
  margin: 0 0 12px;
  font-size: 12px;
  color: #84a5c2;
}
.li-gate-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-top: 12px;
  text-align: left;
}
.li-gate-item {
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(8, 20, 35, 0.85);
  border: 1px solid rgba(45, 212, 191, 0.14);
}
.li-gate-label {
  font-size: 11px;
  color: #6f90ad;
  margin-bottom: 2px;
}
.li-gate-val {
  font-size: 11.5px;
  color: #cde6f8;
}
.li-reading {
  margin-top: 14px;
  padding: 16px;
  border-radius: 8px;
  border: 1px solid rgba(45, 212, 191, 0.3);
  background: rgba(13, 31, 51, 0.85);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.li-error-panel {
  margin-top: 14px;
  padding: 14px 16px;
  border-radius: 8px;
  border: 1px solid rgba(248, 113, 113, 0.45);
  background: rgba(69, 14, 24, 0.35);
}
.li-error-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.li-error-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: #fca5a5;
}
.li-error-meta {
  font-size: 11.5px;
  color: #fda4af;
}
.li-error-list {
  margin: 0;
  padding-left: 18px;
  color: #fecaca;
  font-size: 12px;
}
.li-error-list li {
  margin: 4px 0;
}
.li-audit-bar {
  margin-top: 12px;
  padding: 10px 12px;
  border-radius: 7px;
  background: rgba(11, 27, 45, 0.92);
  border: 1px solid rgba(45, 212, 191, 0.2);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.li-audit-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: 12px;
}
.li-kv {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
}
.li-kv-k {
  color: #6f90ad;
  font-size: 11px;
}
.li-kv-v {
  color: #e6f4ff;
  font-weight: 500;
}
.li-section {
  margin-top: 14px;
  padding: 12px 14px;
  border-radius: 8px;
  background: rgba(10, 24, 41, 0.88);
  border: 1px solid rgba(45, 212, 191, 0.16);
}
.li-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.li-section-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: #e6f4ff;
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.li-section-note {
  font-size: 11.5px;
  color: #7ea0be;
}
.li-limitations-box {
  border-color: rgba(245, 158, 11, 0.34);
  background: linear-gradient(180deg, rgba(48, 34, 11, 0.34) 0%, rgba(16, 26, 40, 0.88) 100%);
}
.li-limitations-list {
  margin: 0;
  padding-left: 18px;
  color: #fde68a;
  font-size: 12px;
}
.li-limitations-list li {
  margin: 4px 0;
}
.li-gaps-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.li-gap-item {
  padding: 8px 10px;
  border-radius: 6px;
  border-left: 3px solid #f59e0b;
  background: rgba(245, 158, 11, 0.08);
}
.li-gap-item-info {
  border-left-color: #38bdf8;
  background: rgba(56, 189, 248, 0.08);
}
.li-gap-title {
  font-size: 12px;
  font-weight: 600;
  color: #fef3c7;
}
.li-gap-item-info .li-gap-title {
  color: #bae6fd;
}
.li-gap-detail {
  margin-top: 2px;
  font-size: 11.5px;
  color: #b8cfe3;
}
.li-gap-ok {
  padding: 8px 10px;
  border-radius: 6px;
  border-left: 3px solid #2dd4bf;
  background: rgba(45, 212, 191, 0.08);
  color: #99f6e4;
  font-size: 12px;
}
.li-elapsed-list {
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.li-elapsed-row {
  display: grid;
  grid-template-columns: 170px minmax(0, 1fr) 150px;
  align-items: center;
  gap: 10px;
}
.li-strategy-label {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.li-swatch {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  flex-shrink: 0;
}
.li-strategy-name {
  font-size: 12px;
  font-weight: 500;
  color: #e6f4ff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.li-strategy-sub {
  font-size: 10.5px;
  color: #7798b6;
}
.li-bar-track {
  position: relative;
  height: 12px;
  border-radius: 3px;
  background: rgba(5, 14, 25, 0.9);
  border: 1px solid rgba(56, 189, 248, 0.14);
  overflow: hidden;
}
.li-bar-fill {
  height: 100%;
  border-radius: 2px;
  transition: width 0.25s ease;
}
.li-bar-missing {
  height: 100%;
  width: 100%;
  background: repeating-linear-gradient(
    -45deg,
    rgba(148, 163, 184, 0.09),
    rgba(148, 163, 184, 0.09) 5px,
    rgba(15, 23, 42, 0.25) 5px,
    rgba(15, 23, 42, 0.25) 10px
  );
}
.li-elapsed-val {
  text-align: right;
  font-size: 11.5px;
  color: #cde6f8;
}
.li-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}
.li-tab {
  appearance: none;
  border: 1px solid rgba(45, 212, 191, 0.18);
  background: rgba(7, 18, 32, 0.85);
  color: #8fb0cc;
  padding: 4px 10px;
  border-radius: 5px;
  font-size: 11.5px;
  cursor: pointer;
  transition: all 0.14s ease;
}
.li-tab:hover {
  color: #e6f4ff;
  border-color: rgba(45, 212, 191, 0.45);
}
.li-tab-active {
  background: rgba(20, 184, 166, 0.2);
  border-color: #2dd4bf;
  color: #99f6e4;
  font-weight: 600;
}
.li-cards-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.li-metric-card {
  padding: 10px 12px;
  border-radius: 7px;
  background: rgba(7, 17, 30, 0.9);
  border: 1px solid rgba(45, 212, 191, 0.14);
}
.li-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.li-card-title {
  font-size: 12px;
  font-weight: 600;
  color: #e6f4ff;
}
.li-card-key {
  font-size: 10.5px;
  color: #6687a6;
  word-break: break-all;
}
.li-card-dir {
  font-size: 10.5px;
  color: #5eead4;
  white-space: nowrap;
  padding: 1px 5px;
  border-radius: 3px;
  background: rgba(45, 212, 191, 0.08);
}
.li-card-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.li-card-row {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr) 74px;
  align-items: center;
  gap: 8px;
}
.li-card-row-name {
  font-size: 11.5px;
  color: #b7d0e5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.li-card-row-val {
  text-align: right;
  font-size: 11.5px;
  color: #dbe9f6;
}
.li-card-row-best {
  color: #5eead4;
  font-weight: 600;
}
.li-missing-text {
  color: #f59e0b;
  font-size: 11px;
}
.li-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.li-search {
  flex: 1 1 200px;
  min-width: 180px;
  padding: 5px 10px;
  border-radius: 5px;
  border: 1px solid rgba(45, 212, 191, 0.25);
  background: #06101c;
  color: #e6f4ff;
  font-size: 12px;
  outline: none;
}
.li-search:focus {
  border-color: #2dd4bf;
}
.li-check-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: #9bb5cc;
  cursor: pointer;
  user-select: none;
}
.li-table-wrap {
  width: 100%;
  overflow-x: auto;
  border: 1px solid rgba(45, 212, 191, 0.14);
  border-radius: 6px;
}
.li-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.li-table th, .li-table td {
  padding: 7px 10px;
  border-bottom: 1px solid rgba(45, 212, 191, 0.1);
  text-align: right;
  white-space: nowrap;
}
.li-table th:first-child, .li-table td:first-child {
  text-align: left;
  position: sticky;
  left: 0;
  background: #091829;
  z-index: 1;
}
.li-table thead th {
  background: #0c2036;
  color: #9dc0dc;
  font-weight: 600;
  font-size: 11.5px;
}
.li-table tbody tr:hover td {
  background: rgba(45, 212, 191, 0.05);
}
.li-table tbody tr:hover td:first-child {
  background: #0d2138;
}
.li-cell-missing {
  color: #f59e0b;
  opacity: 0.9;
}
.li-cell-best {
  color: #5eead4;
  font-weight: 600;
}
.li-empty-note {
  padding: 16px;
  text-align: center;
  color: #7ea0be;
  font-size: 12px;
}
.li-footer-note {
  margin-top: 12px;
  padding-top: 8px;
  border-top: 1px solid rgba(45, 212, 191, 0.12);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: #6b8ca8;
}
@media (max-width: 720px) {
  .li-gate-grid, .li-cards-grid {
    grid-template-columns: 1fr;
  }
  .li-elapsed-row {
    grid-template-columns: 1fr;
    gap: 4px;
  }
  .li-elapsed-val {
    text-align: left;
  }
}
`

export default function LabImport(): React.ReactElement {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const readSeqRef = useRef<number>(0)

  const [importState, setImportState] = useState<ImportState>({ status: 'idle' })
  const [dragActive, setDragActive] = useState<boolean>(false)
  const [activeCategory, setActiveCategory] = useState<MetricCategory>('core')
  const [tableScopeAll, setTableScopeAll] = useState<boolean>(false)
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [onlyDiff, setOnlyDiff] = useState<boolean>(false)
  const [onlyMissing, setOnlyMissing] = useState<boolean>(false)

  const handleFile = async (file: File): Promise<void> => {
    const seq = readSeqRef.current + 1
    readSeqRef.current = seq

    if (file.size === 0) {
      setImportState({
        status: 'error',
        fileName: file.name,
        fileSize: file.size,
        reasons: ['文件为空（0 B），无法解析为 GPU Scheduler Lab result/v1 契约。'],
      })
      return
    }

    if (file.size > MAX_FILE_BYTES) {
      setImportState({
        status: 'error',
        fileName: file.name,
        fileSize: file.size,
        reasons: [
          `文件体积 ${formatBytes(file.size)} 超过本地安全上限 16.00 MB（${MAX_FILE_BYTES.toLocaleString('zh-CN')} B），已拒绝读取以防内存溢出。`,
        ],
      })
      return
    }

    setImportState({
      status: 'reading',
      fileName: file.name,
      fileSize: file.size,
    })

    try {
      const text = await readFileAsText(file)
      if (readSeqRef.current !== seq) {
        return
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch (err) {
        const message = err instanceof Error ? err.message : '未知语法错误'
        setImportState({
          status: 'error',
          fileName: file.name,
          fileSize: file.size,
          reasons: [`JSON 解析失败：${message}`],
        })
        return
      }

      const validation = validateContract(parsed)
      if (!validation.ok) {
        setImportState({
          status: 'error',
          fileName: file.name,
          fileSize: file.size,
          reasons: validation.reasons,
        })
        return
      }

      const now = new Date()
      const hh = String(now.getHours()).padStart(2, '0')
      const mm = String(now.getMinutes()).padStart(2, '0')
      const ss = String(now.getSeconds()).padStart(2, '0')

      setImportState({
        status: 'loaded',
        fileName: file.name,
        fileSize: file.size,
        loadedAt: `${hh}:${mm}:${ss}`,
        payload: validation.payload,
      })
      setActiveCategory('core')
      setSearchQuery('')
      setOnlyDiff(false)
      setOnlyMissing(false)
    } catch (err) {
      if (readSeqRef.current !== seq) {
        return
      }
      const message = err instanceof Error ? err.message : '读取失败'
      setImportState({
        status: 'error',
        fileName: file.name,
        fileSize: file.size,
        reasons: [message],
      })
    }
  }

  const handleInputChange = (event: React.ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) {
      void handleFile(file)
    }
  }

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    if (!dragActive) {
      setDragActive(true)
    }
  }

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    setDragActive(false)
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    setDragActive(false)
    const file = event.dataTransfer.files?.[0]
    if (file) {
      void handleFile(file)
    }
  }

  const triggerFilePicker = (): void => {
    fileInputRef.current?.click()
  }

  const handleDropKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      triggerFilePicker()
    }
  }

  const handleReset = (): void => {
    readSeqRef.current += 1
    setImportState({ status: 'idle' })
  }

  const loadedPayload = importState.status === 'loaded' ? importState.payload : null

  const evidenceGaps = useMemo<EvidenceGap[]>(() => {
    if (!loadedPayload) {
      return []
    }
    return analyzeEvidenceGaps(loadedPayload)
  }, [loadedPayload])

  const extraMetricSpecs = useMemo<MetricSpec[]>(() => {
    if (!loadedPayload) {
      return []
    }
    const extraKeySet = new Set<string>()
    loadedPayload.strategies.forEach((s) => {
      Object.keys(s.numericMetrics).forEach((k) => {
        if (!hasOwn(METRIC_SPEC_MAP, k)) {
          extraKeySet.add(k)
        }
      })
      s.nonNumericMetricKeys.forEach((k) => {
        if (!hasOwn(METRIC_SPEC_MAP, k)) {
          extraKeySet.add(k)
        }
      })
    })
    return Array.from(extraKeySet)
      .sort()
      .map((key) => ({
        key,
        label: key,
        category: 'resilience',
        format: 'decimal',
        better: 'neutral',
      }))
  }, [loadedPayload])

  const observedMetricCount = useMemo<number>(() => {
    if (!loadedPayload) {
      return 0
    }
    const keys = new Set<string>()
    loadedPayload.strategies.forEach((s) => {
      Object.keys(s.numericMetrics).forEach((k) => keys.add(k))
    })
    return keys.size
  }, [loadedPayload])

  const activeBarSpecs = useMemo<MetricSpec[]>(() => {
    if (activeCategory === 'core') {
      const specs: MetricSpec[] = []
      for (const key of CORE_METRIC_KEYS) {
        const spec = METRIC_SPEC_MAP[key]
        if (spec) {
          specs.push(spec)
        }
      }
      return specs
    }
    if (activeCategory === 'extra') {
      return extraMetricSpecs
    }
    return METRIC_SPECS.filter((spec) => spec.category === activeCategory)
  }, [activeCategory, extraMetricSpecs])

  const tableSpecs = useMemo<MetricSpec[]>(() => {
    if (!loadedPayload) {
      return []
    }
    const baseSpecs: MetricSpec[] = tableScopeAll
      ? [...METRIC_SPECS, ...extraMetricSpecs]
      : activeBarSpecs

    const query = searchQuery.trim().toLowerCase()
    const { strategies } = loadedPayload

    return baseSpecs.filter((spec) => {
      if (
        query.length > 0 &&
        !spec.key.toLowerCase().includes(query) &&
        !spec.label.toLowerCase().includes(query)
      ) {
        return false
      }

      const values = strategies.map((s) =>
        hasOwn(s.numericMetrics, spec.key) ? (s.numericMetrics[spec.key] ?? null) : null,
      )

      if (onlyMissing && !values.some((v) => v === null)) {
        return false
      }

      if (onlyDiff) {
        const present = values.filter((v): v is number => v !== null)
        const hasMissing = present.length !== values.length
        if (present.length === 0) {
          return false
        }
        const first = present[0] ?? 0
        const varies = present.some((v) => Math.abs(v - first) > 1e-12)
        if (!varies && !hasMissing) {
          return false
        }
      }

      return true
    })
  }, [
    loadedPayload,
    tableScopeAll,
    activeBarSpecs,
    extraMetricSpecs,
    searchQuery,
    onlyDiff,
    onlyMissing,
  ])

  const maxElapsedSeconds = useMemo<number>(() => {
    if (!loadedPayload || loadedPayload.strategies.length === 0) {
      return 0
    }
    return loadedPayload.strategies.reduce(
      (maxVal, s) => (s.elapsedSeconds > maxVal ? s.elapsedSeconds : maxVal),
      0,
    )
  }, [loadedPayload])

  return (
    <div className="li-root">
      <style>{STYLES}</style>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="li-file-input"
        onChange={handleInputChange}
      />

      <div className="li-header">
        <div className="li-title-wrap">
          <div className="li-title-row">
            <span className="li-title-dot" aria-hidden="true" />
            <h2 className="li-title">GPU Scheduler Lab 仿真结果</h2>
            <span className="li-badge li-mono">{EXPECTED_CONTRACT_VERSION}</span>
            <span className="li-badge li-badge-amber li-mono">仅限 {EXPECTED_EVIDENCE_KIND}</span>
          </div>
          <p className="li-subtitle">
            本地只读校验与多策略横向对比 · 无外联传输 · 上限 16 MB · 未知与缺失值严格留空不填零
          </p>
        </div>

        <div className="li-actions">
          <button type="button" className="li-btn" onClick={triggerFilePicker}>
            {importState.status === 'loaded' ? '更换结果文件' : '选择本地 JSON'}
          </button>
          {importState.status !== 'idle' && (
            <button type="button" className="li-btn li-btn-ghost" onClick={handleReset}>
              清空
            </button>
          )}
        </div>
      </div>

      {importState.status === 'idle' && (
        <div
          role="button"
          tabIndex={0}
          className={`li-dropzone${dragActive ? ' li-dropzone-active' : ''}`}
          onClick={triggerFilePicker}
          onKeyDown={handleDropKeyDown}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <svg
            className="li-drop-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3v12" />
            <path d="m7 8 5-5 5 5" />
            <path d="M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
          </svg>
          <p className="li-drop-title">
            拖入或点击选择 GPU Scheduler Lab 导出的 result/v1 JSON 文件
          </p>
          <p className="li-drop-desc">纯浏览器本地只读解析，不修改原文件、不发起任何网络请求</p>
          <div className="li-gate-grid">
            <div className="li-gate-item">
              <div className="li-gate-label">契约与来源门禁</div>
              <div className="li-gate-val li-mono">result/v1 · SIMULATED</div>
            </div>
            <div className="li-gate-item">
              <div className="li-gate-label">文件体积上限</div>
              <div className="li-gate-val li-mono">&le; 16.00 MB (严格阻断)</div>
            </div>
            <div className="li-gate-item">
              <div className="li-gate-label">缺失数据纪律</div>
              <div className="li-gate-val">未知留空（—），严禁填 0</div>
            </div>
          </div>
        </div>
      )}

      {importState.status === 'reading' && (
        <div className="li-reading">
          <div>
            <strong>正在本地校验契约与解析指标…</strong>
            <div className="li-section-note li-mono">
              {importState.fileName} · {formatBytes(importState.fileSize)}
            </div>
          </div>
          <span className="li-badge">只读读取中</span>
        </div>
      )}

      {importState.status === 'error' && (
        <div className="li-error-panel" role="alert">
          <div className="li-error-head">
            <h3 className="li-error-title">契约校验未通过，已拒绝导入</h3>
            <span className="li-error-meta li-mono">
              {importState.fileName} · {formatBytes(importState.fileSize)}
            </span>
          </div>
          <ul className="li-error-list">
            {importState.reasons.map((reason, idx) => (
              <li key={idx}>{reason}</li>
            ))}
          </ul>
        </div>
      )}

      {importState.status === 'loaded' && loadedPayload && (
        <React.Fragment>
          <div className="li-audit-bar">
            <div className="li-audit-group">
              <span className="li-kv">
                <span className="li-kv-k">文件</span>
                <span className="li-kv-v li-mono">{importState.fileName}</span>
              </span>
              <span className="li-kv">
                <span className="li-kv-k">体积</span>
                <span className="li-kv-v li-mono">{formatBytes(importState.fileSize)}</span>
              </span>
              <span className="li-kv">
                <span className="li-kv-k">策略数</span>
                <span className="li-kv-v li-mono">{loadedPayload.strategies.length}</span>
              </span>
              <span className="li-kv">
                <span className="li-kv-k">已观测指标</span>
                <span className="li-kv-v li-mono">{observedMetricCount}</span>
              </span>
              <span className="li-kv">
                <span className="li-kv-k">载入时刻</span>
                <span className="li-kv-v li-mono">{importState.loadedAt}</span>
              </span>
            </div>
            <div className="li-badges">
              <span className="li-badge">契约核验通过</span>
              <span className="li-badge li-badge-amber li-mono">{loadedPayload.evidenceKind}</span>
              {loadedPayload.extraTopMeta.map((meta) => (
                <span key={meta.key} className="li-badge li-badge-slate li-mono">
                  {meta.key}: {meta.value}
                </span>
              ))}
            </div>
          </div>

          <section className="li-section li-limitations-box">
            <div className="li-section-head">
              <h3 className="li-section-title">
                <span>仿真局限与适用边界（limitations）</span>
                <span className="li-badge li-badge-amber li-mono">
                  {loadedPayload.limitations.length} 条必读声明
                </span>
              </h3>
              <span className="li-section-note">
                结果仅代表仿真模型行为，不可直接外推为真实生产集群实测
              </span>
            </div>
            <ol className="li-limitations-list">
              {loadedPayload.limitations.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ol>
          </section>

          <section className="li-section">
            <div className="li-section-head">
              <h3 className="li-section-title">
                <span>证据完整性与缺失提示</span>
                <span className="li-badge li-badge-slate li-mono">
                  {evidenceGaps.length} 项检出
                </span>
              </h3>
              <span className="li-section-note">缺失或非有限数值字段统一显示“—”，不以 0 替代</span>
            </div>
            {evidenceGaps.length === 0 ? (
              <div className="li-gap-ok">
                已导入策略均具备核心对比指标、作业明细与轨迹记录，跨策略字段口径一致（仍须遵守上方
                limitations 约束）。
              </div>
            ) : (
              <div className="li-gaps-grid">
                {evidenceGaps.map((gap) => (
                  <div
                    key={gap.id}
                    className={`li-gap-item${gap.severity === 'info' ? ' li-gap-item-info' : ''}`}
                  >
                    <div className="li-gap-title">{gap.title}</div>
                    <div className="li-gap-detail">{gap.detail}</div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="li-section">
            <div className="li-section-head">
              <h3 className="li-section-title">
                <span>各策略仿真运行耗时</span>
                <span className="li-badge li-badge-amber">进程基准 · 非集群墙钟</span>
              </h3>
              <span className="li-section-note">
                elapsed_seconds 为仿真进程执行该策略的计算耗时，非真实 GPU 集群作业运行时间
              </span>
            </div>

            {loadedPayload.strategies.length === 0 ? (
              <div className="li-empty-note">当前契约文件未包含策略结果记录。</div>
            ) : (
              <div className="li-elapsed-list">
                {loadedPayload.strategies.map((strategy) => {
                  const ratio =
                    maxElapsedSeconds > 0
                      ? Math.max(
                          0,
                          Math.min(100, (strategy.elapsedSeconds / maxElapsedSeconds) * 100),
                        )
                      : 0
                  return (
                    <div key={strategy.id} className="li-elapsed-row">
                      <div className="li-strategy-label">
                        <span
                          className="li-swatch"
                          style={{ backgroundColor: strategy.color }}
                          aria-hidden="true"
                        />
                        <div style={{ minWidth: 0 }}>
                          <div className="li-strategy-name" title={strategy.displayName}>
                            {strategy.displayName}
                          </div>
                          <div className="li-strategy-sub li-mono">
                            jobs: {strategy.jobCount} · trace:{' '}
                            {strategy.traceProvided ? String(strategy.traceCount ?? 0) : '未附带'}
                          </div>
                        </div>
                      </div>
                      <div className="li-bar-track" aria-hidden="true">
                        <div
                          className="li-bar-fill"
                          style={{
                            width: `${ratio}%`,
                            backgroundColor: strategy.color,
                          }}
                        />
                      </div>
                      <div className="li-elapsed-val li-mono">
                        {formatElapsedSeconds(strategy.elapsedSeconds)}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          <section className="li-section">
            <div className="li-section-head">
              <h3 className="li-section-title">多策略指标柱条对比</h3>
              <span className="li-section-note">
                比例类指标默认按 0%–100% 满量程绘制；其余指标按同组最大观测值归一
              </span>
            </div>

            <div className="li-tabs" role="tablist" aria-label="指标分组">
              {CATEGORY_TABS.map((tab) => {
                const count =
                  tab.id === 'core'
                    ? CORE_METRIC_KEYS.length
                    : tab.id === 'extra'
                      ? extraMetricSpecs.length
                      : METRIC_SPECS.filter((s) => s.category === tab.id).length
                if (tab.id === 'extra' && count === 0) {
                  return null
                }
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={activeCategory === tab.id}
                    className={`li-tab${activeCategory === tab.id ? ' li-tab-active' : ''}`}
                    onClick={() => setActiveCategory(tab.id)}
                  >
                    {tab.label} ({count})
                  </button>
                )
              })}
            </div>

            {loadedPayload.strategies.length === 0 ? (
              <div className="li-empty-note">无策略数据可供柱条对比。</div>
            ) : activeBarSpecs.length === 0 ? (
              <div className="li-empty-note">当前分组暂无可展示指标。</div>
            ) : (
              <div className="li-cards-grid">
                {activeBarSpecs.map((spec) => {
                  const values = loadedPayload.strategies.map((s) =>
                    hasOwn(s.numericMetrics, spec.key)
                      ? (s.numericMetrics[spec.key] ?? null)
                      : null,
                  )
                  const validNums = values.filter((v): v is number => v !== null)
                  const maxObserved =
                    validNums.length > 0 ? validNums.reduce((m, v) => (v > m ? v : m), 0) : 0
                  const scaleMax =
                    spec.format === 'percent'
                      ? Math.max(1, maxObserved)
                      : spec.key === 'jains_fairness_index' ||
                          spec.key === 'queue_service_jains_index'
                        ? Math.max(1, maxObserved)
                        : maxObserved
                  const bestVal = getBestValue(values, spec.better)

                  return (
                    <div key={spec.key} className="li-metric-card">
                      <div className="li-card-head">
                        <div>
                          <div className="li-card-title">{spec.label}</div>
                          <div className="li-card-key li-mono">{spec.key}</div>
                        </div>
                        <span className="li-card-dir">{directionBadge(spec.better)}</span>
                      </div>

                      <div className="li-card-rows">
                        {loadedPayload.strategies.map((strategy, sIdx) => {
                          const val = values[sIdx] ?? null
                          const isMissing = val === null
                          const isBest =
                            val !== null && bestVal !== null && Math.abs(val - bestVal) < 1e-12
                          const widthPct =
                            val !== null && scaleMax > 0
                              ? Math.max(0, Math.min(100, (val / scaleMax) * 100))
                              : 0

                          return (
                            <div key={strategy.id} className="li-card-row">
                              <span className="li-card-row-name" title={strategy.displayName}>
                                {strategy.displayName}
                              </span>
                              <div className="li-bar-track" aria-hidden="true">
                                {isMissing ? (
                                  <div className="li-bar-missing" />
                                ) : (
                                  <div
                                    className="li-bar-fill"
                                    style={{
                                      width: `${widthPct}%`,
                                      backgroundColor: strategy.color,
                                    }}
                                  />
                                )}
                              </div>
                              <span
                                className={`li-card-row-val li-mono${
                                  isMissing ? ' li-missing-text' : isBest ? ' li-card-row-best' : ''
                                }`}
                                title={
                                  isMissing
                                    ? `${spec.key} 未上报或非有限数值（未填零）`
                                    : `${spec.key} = ${val}`
                                }
                              >
                                {isMissing ? '缺失' : formatMetricValue(val, spec.format)}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          <section className="li-section">
            <div className="li-section-head">
              <h3 className="li-section-title">完整指标对照矩阵</h3>
              <span className="li-section-note">
                当前显示 {tableSpecs.length} 项 · 缺失值显示“—”
              </span>
            </div>

            <div className="li-controls">
              <input
                type="text"
                className="li-search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="筛选中文指标名或原始 key（如 turnaround、fragmentation）…"
                aria-label="筛选指标"
              />
              <label className="li-check-label">
                <input
                  type="checkbox"
                  checked={tableScopeAll}
                  onChange={(e) => setTableScopeAll(e.target.checked)}
                />
                <span>展示全部分组指标</span>
              </label>
              <label className="li-check-label">
                <input
                  type="checkbox"
                  checked={onlyDiff}
                  onChange={(e) => setOnlyDiff(e.target.checked)}
                />
                <span>仅看存在差异</span>
              </label>
              <label className="li-check-label">
                <input
                  type="checkbox"
                  checked={onlyMissing}
                  onChange={(e) => setOnlyMissing(e.target.checked)}
                />
                <span>仅看含缺失项</span>
              </label>
            </div>

            {loadedPayload.strategies.length === 0 ? (
              <div className="li-empty-note">无策略记录。</div>
            ) : tableSpecs.length === 0 ? (
              <div className="li-empty-note">当前筛选条件下无匹配指标。</div>
            ) : (
              <div className="li-table-wrap">
                <table className="li-table">
                  <thead>
                    <tr>
                      <th>指标（中文 / key）</th>
                      {loadedPayload.strategies.map((s) => (
                        <th key={s.id}>
                          <span
                            className="li-swatch"
                            style={{
                              backgroundColor: s.color,
                              display: 'inline-block',
                              marginRight: 6,
                              verticalAlign: 'middle',
                            }}
                            aria-hidden="true"
                          />
                          {s.displayName}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {tableSpecs.map((spec) => {
                      const values = loadedPayload.strategies.map((s) =>
                        hasOwn(s.numericMetrics, spec.key)
                          ? (s.numericMetrics[spec.key] ?? null)
                          : null,
                      )
                      const bestVal = getBestValue(values, spec.better)
                      return (
                        <tr key={spec.key}>
                          <td>
                            <div>{spec.label}</div>
                            <div className="li-card-key li-mono">{spec.key}</div>
                          </td>
                          {loadedPayload.strategies.map((strategy, idx) => {
                            const val = values[idx] ?? null
                            const isMissing = val === null
                            const isBest =
                              val !== null && bestVal !== null && Math.abs(val - bestVal) < 1e-12
                            return (
                              <td
                                key={strategy.id}
                                className={`li-mono${
                                  isMissing ? ' li-cell-missing' : isBest ? ' li-cell-best' : ''
                                }`}
                                title={
                                  isMissing
                                    ? `${strategy.displayName} 缺少 ${spec.key}（未填零）`
                                    : `${spec.key} = ${val}`
                                }
                              >
                                {isMissing ? '—' : formatMetricValue(val, spec.format)}
                              </td>
                            )
                          })}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </React.Fragment>
      )}

      <div className="li-footer-note">
        <span>本地只读 · 仅接受 GPU Scheduler Lab result/v1 (SIMULATED)</span>
        <span className="li-mono">16 MB · 离线</span>
      </div>
    </div>
  )
}
