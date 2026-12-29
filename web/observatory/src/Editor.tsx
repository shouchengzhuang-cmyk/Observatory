import './Editor.css'
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from 'react'
import {
  AlertCircle,
  ArrowUpDown,
  Copy,
  Layers,
  Play,
  Plus,
  RotateCcw,
  Server,
  Trash2,
  X,
} from 'lucide-react'
import type { Scenario, Job, Cluster } from './types'

type ClusterField = keyof Cluster
type JobEditableField =
  'arrival_time' | 'duration_seconds' | 'gpu_count' | 'cpu_millicores' | 'memory_mb' | 'priority'

interface ClusterDraft {
  worker_count: string
  gpus_per_worker: string
  worker_cpu_millicores: string
  worker_memory_mb: string
  worker_concurrency: string
}

interface JobDraft {
  rowKey: string
  id: number
  arrival_time: string
  duration_seconds: string
  gpu_count: string
  cpu_millicores: string
  memory_mb: string
  priority: string
}

interface ValidationIssue {
  fieldKey: string
  message: string
}

interface RowErrors {
  id?: string
  arrival_time?: string
  duration_seconds?: string
  gpu_count?: string
  cpu_millicores?: string
  memory_mb?: string
  priority?: string
}

interface ValidationResult {
  clusterErrors: Partial<Record<ClusterField, string>>
  fitTargetError?: string
  listError?: string
  rowErrors: Record<string, RowErrors>
  issues: ValidationIssue[]
  parsedCluster: Partial<Cluster>
  scenario: Scenario | null
}

const LIMITS = {
  worker_count: { min: 1, max: 16 },
  gpus_per_worker: { min: 1, max: 16 },
  worker_cpu_millicores: { min: 1, max: 512000 },
  worker_memory_mb: { min: 1, max: 1048576 },
  worker_concurrency: { min: 1, max: 64 },
  job_count: { min: 1, max: 64 },
  job_id: { min: 1, max: 99999 },
  arrival_time: { min: 0, max: 86400 },
  duration_seconds: { min: 1, max: 86400 },
  gpu_count: { min: 1, max: 16 },
  cpu_millicores: { min: 1, max: 512000 },
  memory_mb: { min: 1, max: 1048576 },
  priority: { min: 0, max: 100 },
} as const

function parseStrictInt(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^-?\d+$/.test(trimmed)) {
    return null
  }
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value)) {
    return null
  }
  return value
}

function validateIntField(
  raw: string,
  min: number,
  max: number,
  unit = '',
): { value: number | null; error?: string } {
  const trimmed = raw.trim()
  if (trimmed === '') {
    return { value: null, error: '不能为空' }
  }
  const parsed = parseStrictInt(trimmed)
  if (parsed === null) {
    return { value: null, error: '须为整数' }
  }
  if (parsed < min || parsed > max) {
    const suffix = unit ? ` ${unit}` : ''
    return { value: parsed, error: `范围 ${min}～${max}${suffix}` }
  }
  return { value: parsed }
}

function toClusterDraft(cluster: Cluster): ClusterDraft {
  return {
    worker_count: String(cluster.worker_count),
    gpus_per_worker: String(cluster.gpus_per_worker),
    worker_cpu_millicores: String(cluster.worker_cpu_millicores),
    worker_memory_mb: String(cluster.worker_memory_mb),
    worker_concurrency: String(cluster.worker_concurrency),
  }
}

function toJobDraft(job: Job, rowKey: string): JobDraft {
  return {
    rowKey,
    id: job.id,
    arrival_time: String(job.arrival_time),
    duration_seconds: String(job.duration_seconds),
    gpu_count: String(job.gpu_count),
    cpu_millicores: String(job.cpu_millicores),
    memory_mb: String(job.memory_mb),
    priority: String(job.priority),
  }
}

function sortJobDrafts(rows: readonly JobDraft[]): JobDraft[] {
  return rows
    .map((row, index) => ({
      row,
      index,
      arrival: parseStrictInt(row.arrival_time),
    }))
    .sort((a, b) => {
      if (a.arrival !== null && b.arrival !== null) {
        if (a.arrival !== b.arrival) {
          return a.arrival - b.arrival
        }
      } else if (a.arrival !== null) {
        return -1
      } else if (b.arrival !== null) {
        return 1
      }
      if (a.row.id !== b.row.id) {
        return a.row.id - b.row.id
      }
      return a.index - b.index
    })
    .map((entry) => entry.row)
}

function isJobDraftsSorted(rows: readonly JobDraft[]): boolean {
  const sorted = sortJobDrafts(rows)
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i]?.rowKey !== sorted[i]?.rowKey) {
      return false
    }
  }
  return true
}

function allocateNextJobId(rows: readonly JobDraft[]): number {
  const used = new Set<number>()
  let maxValid = 0
  for (const row of rows) {
    if (Number.isInteger(row.id) && row.id >= LIMITS.job_id.min && row.id <= LIMITS.job_id.max) {
      used.add(row.id)
      if (row.id > maxValid) {
        maxValid = row.id
      }
    }
  }
  if (maxValid < LIMITS.job_id.max) {
    return maxValid + 1
  }
  for (let candidate = LIMITS.job_id.min; candidate <= LIMITS.job_id.max; candidate += 1) {
    if (!used.has(candidate)) {
      return candidate
    }
  }
  return LIMITS.job_id.max
}

function validateScenarioDraft(
  clusterDraft: ClusterDraft,
  fitTargetDraft: string,
  jobDrafts: readonly JobDraft[],
): ValidationResult {
  const clusterErrors: Partial<Record<ClusterField, string>> = {}
  const rowErrors: Record<string, RowErrors> = {}
  const issues: ValidationIssue[] = []
  const parsedCluster: Partial<Cluster> = {}

  const checkCluster = (
    field: ClusterField,
    label: string,
    min: number,
    max: number,
    unit = '',
  ): number | null => {
    const res = validateIntField(clusterDraft[field], min, max, unit)
    if (res.error) {
      clusterErrors[field] = res.error
      issues.push({
        fieldKey: `cluster.${field}`,
        message: `${label}：${res.error}`,
      })
      return null
    }
    if (res.value !== null) {
      parsedCluster[field] = res.value
    }
    return res.value
  }

  const workerCount = checkCluster(
    'worker_count',
    '节点数',
    LIMITS.worker_count.min,
    LIMITS.worker_count.max,
  )
  const gpusPerWorker = checkCluster(
    'gpus_per_worker',
    '每机卡数',
    LIMITS.gpus_per_worker.min,
    LIMITS.gpus_per_worker.max,
  )
  const workerCpu = checkCluster(
    'worker_cpu_millicores',
    '单机 CPU',
    LIMITS.worker_cpu_millicores.min,
    LIMITS.worker_cpu_millicores.max,
    'm',
  )
  const workerMemory = checkCluster(
    'worker_memory_mb',
    '单机内存',
    LIMITS.worker_memory_mb.min,
    LIMITS.worker_memory_mb.max,
    'MB',
  )
  const workerConcurrency = checkCluster(
    'worker_concurrency',
    '单机并发',
    LIMITS.worker_concurrency.min,
    LIMITS.worker_concurrency.max,
  )

  const maxFitTarget = gpusPerWorker ?? LIMITS.gpus_per_worker.max
  let fitTargetError: string | undefined
  let parsedFitTarget: number | null = null
  const fitTrimmed = fitTargetDraft.trim()
  if (fitTrimmed === '') {
    fitTargetError = '不能为空'
  } else {
    const parsed = parseStrictInt(fitTrimmed)
    if (parsed === null) {
      fitTargetError = '须为整数'
    } else if (parsed < 0 || parsed > maxFitTarget) {
      fitTargetError = `须为 0（均匀）或 1～${maxFitTarget}`
    } else {
      parsedFitTarget = parsed
    }
  }
  if (fitTargetError) {
    issues.push({
      fieldKey: 'fit_target',
      message: `放置策略目标：${fitTargetError}`,
    })
  }

  let listError: string | undefined
  if (jobDrafts.length < LIMITS.job_count.min) {
    listError = `至少需要 ${LIMITS.job_count.min} 条任务`
    issues.push({ fieldKey: 'jobs.list', message: `任务队列：${listError}` })
  } else if (jobDrafts.length > LIMITS.job_count.max) {
    listError = `最多支持 ${LIMITS.job_count.max} 条任务（当前 ${jobDrafts.length} 条）`
    issues.push({ fieldKey: 'jobs.list', message: `任务队列：${listError}` })
  }

  const idCounts = new Map<number, number>()
  for (const row of jobDrafts) {
    idCounts.set(row.id, (idCounts.get(row.id) ?? 0) + 1)
  }

  const parsedJobs: Job[] = []

  for (const row of jobDrafts) {
    const err: RowErrors = {}
    const rowTag = `任务 #${row.id}`

    if (!Number.isSafeInteger(row.id) || row.id < LIMITS.job_id.min || row.id > LIMITS.job_id.max) {
      err.id = `须为 ${LIMITS.job_id.min}～${LIMITS.job_id.max} 整数`
      issues.push({
        fieldKey: `job.${row.rowKey}.arrival_time`,
        message: `${rowTag} ID：${err.id}`,
      })
    } else if ((idCounts.get(row.id) ?? 0) > 1) {
      err.id = 'ID 重复'
      issues.push({
        fieldKey: `job.${row.rowKey}.arrival_time`,
        message: `${rowTag}：ID 重复，请删除重复项`,
      })
    }

    const arrival = validateIntField(
      row.arrival_time,
      LIMITS.arrival_time.min,
      LIMITS.arrival_time.max,
      's',
    )
    if (arrival.error) {
      err.arrival_time = arrival.error
      issues.push({
        fieldKey: `job.${row.rowKey}.arrival_time`,
        message: `${rowTag} 到达时间：${arrival.error}`,
      })
    }

    const duration = validateIntField(
      row.duration_seconds,
      LIMITS.duration_seconds.min,
      LIMITS.duration_seconds.max,
      's',
    )
    if (duration.error) {
      err.duration_seconds = duration.error
      issues.push({
        fieldKey: `job.${row.rowKey}.duration_seconds`,
        message: `${rowTag} 时长：${duration.error}`,
      })
    }

    const gpu = validateIntField(row.gpu_count, LIMITS.gpu_count.min, LIMITS.gpu_count.max, '卡')
    if (gpu.error) {
      err.gpu_count = gpu.error
      issues.push({
        fieldKey: `job.${row.rowKey}.gpu_count`,
        message: `${rowTag} GPU：${gpu.error}`,
      })
    } else if (gpu.value !== null && gpusPerWorker !== null && gpu.value > gpusPerWorker) {
      err.gpu_count = `超单机上限 (≤${gpusPerWorker})`
      issues.push({
        fieldKey: `job.${row.rowKey}.gpu_count`,
        message: `${rowTag} GPU：需要 ${gpu.value} 卡，超出每机卡数 ${gpusPerWorker}`,
      })
    }

    const cpu = validateIntField(
      row.cpu_millicores,
      LIMITS.cpu_millicores.min,
      LIMITS.cpu_millicores.max,
      'm',
    )
    if (cpu.error) {
      err.cpu_millicores = cpu.error
      issues.push({
        fieldKey: `job.${row.rowKey}.cpu_millicores`,
        message: `${rowTag} CPU：${cpu.error}`,
      })
    } else if (cpu.value !== null && workerCpu !== null && cpu.value > workerCpu) {
      err.cpu_millicores = `超单机上限 (≤${workerCpu})`
      issues.push({
        fieldKey: `job.${row.rowKey}.cpu_millicores`,
        message: `${rowTag} CPU：需要 ${cpu.value} m，超出单机 CPU ${workerCpu} m`,
      })
    }

    const memory = validateIntField(row.memory_mb, LIMITS.memory_mb.min, LIMITS.memory_mb.max, 'MB')
    if (memory.error) {
      err.memory_mb = memory.error
      issues.push({
        fieldKey: `job.${row.rowKey}.memory_mb`,
        message: `${rowTag} 内存：${memory.error}`,
      })
    } else if (memory.value !== null && workerMemory !== null && memory.value > workerMemory) {
      err.memory_mb = `超单机上限 (≤${workerMemory})`
      issues.push({
        fieldKey: `job.${row.rowKey}.memory_mb`,
        message: `${rowTag} 内存：需要 ${memory.value} MB，超出单机内存 ${workerMemory} MB`,
      })
    }

    const priority = validateIntField(row.priority, LIMITS.priority.min, LIMITS.priority.max)
    if (priority.error) {
      err.priority = priority.error
      issues.push({
        fieldKey: `job.${row.rowKey}.priority`,
        message: `${rowTag} 优先级：${priority.error}`,
      })
    }

    if (Object.keys(err).length > 0) {
      rowErrors[row.rowKey] = err
    } else if (
      arrival.value !== null &&
      duration.value !== null &&
      gpu.value !== null &&
      cpu.value !== null &&
      memory.value !== null &&
      priority.value !== null
    ) {
      parsedJobs.push({
        id: row.id,
        arrival_time: arrival.value,
        duration_seconds: duration.value,
        gpu_count: gpu.value,
        cpu_millicores: cpu.value,
        memory_mb: memory.value,
        priority: priority.value,
      })
    }
  }

  let scenario: Scenario | null = null
  if (
    issues.length === 0 &&
    workerCount !== null &&
    gpusPerWorker !== null &&
    workerCpu !== null &&
    workerMemory !== null &&
    workerConcurrency !== null &&
    parsedFitTarget !== null
  ) {
    const sortedJobs = [...parsedJobs].sort(
      (a, b) => a.arrival_time - b.arrival_time || a.id - b.id,
    )
    scenario = {
      cluster: {
        worker_count: workerCount,
        gpus_per_worker: gpusPerWorker,
        worker_cpu_millicores: workerCpu,
        worker_memory_mb: workerMemory,
        worker_concurrency: workerConcurrency,
      },
      jobs: sortedJobs,
      fit_target: parsedFitTarget,
    }
  }

  return {
    clusterErrors,
    fitTargetError,
    listError,
    rowErrors,
    issues,
    parsedCluster,
    scenario,
  }
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US')
}

export default function Editor({
  initial,
  onRun,
  onClose,
}: {
  initial: Scenario
  onRun: (s: Scenario) => void
  onClose: () => void
}) {
  const titleId = useId()
  const fieldPrefix = useId()
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const firstInputRef = useRef<HTMLInputElement | null>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const keySeqRef = useRef<number>(0)
  const fieldRegistryRef = useRef<Map<string, HTMLElement>>(new Map())
  const pendingFocusKeyRef = useRef<string | null>(null)

  const nextRowKey = useCallback((): string => {
    keySeqRef.current += 1
    return `r${keySeqRef.current}`
  }, [])

  const buildInitialJobs = useCallback(
    (source: Scenario): JobDraft[] =>
      sortJobDrafts(source.jobs.map((job) => toJobDraft(job, nextRowKey()))),
    [nextRowKey],
  )

  const [clusterDraft, setClusterDraft] = useState<ClusterDraft>(() =>
    toClusterDraft(initial.cluster),
  )
  const [fitTargetDraft, setFitTargetDraft] = useState<string>(() => String(initial.fit_target))
  const [jobDrafts, setJobDrafts] = useState<JobDraft[]>(() => buildInitialJobs(initial))
  const [recentRowKey, setRecentRowKey] = useState<string | null>(null)

  const registerField = useCallback(
    (key: string) => (el: HTMLElement | null) => {
      if (el) {
        fieldRegistryRef.current.set(key, el)
      } else {
        fieldRegistryRef.current.delete(key)
      }
    },
    [],
  )

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) {
      return
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null

    if (!dialog.open) {
      dialog.showModal()
    }

    const focusTimer = window.requestAnimationFrame(() => {
      const target = firstInputRef.current
      if (target) {
        target.focus()
      } else {
        dialog.focus()
      }
    })

    return () => {
      window.cancelAnimationFrame(focusTimer)
      if (dialog.open) {
        dialog.close()
      }
      const prev = previousFocusRef.current
      if (prev && prev.isConnected) {
        prev.focus()
      }
    }
  }, [])

  useEffect(() => {
    const targetKey = pendingFocusKeyRef.current
    if (!targetKey) {
      return
    }
    pendingFocusKeyRef.current = null
    const el = fieldRegistryRef.current.get(targetKey)
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      el.focus()
      if (el instanceof HTMLInputElement) {
        el.select()
      }
    }
  }, [jobDrafts])

  useEffect(() => {
    if (!recentRowKey) {
      return
    }
    const timer = window.setTimeout(() => {
      setRecentRowKey(null)
    }, 1400)
    return () => window.clearTimeout(timer)
  }, [recentRowKey])

  const validation = useMemo(
    () => validateScenarioDraft(clusterDraft, fitTargetDraft, jobDrafts),
    [clusterDraft, fitTargetDraft, jobDrafts],
  )

  const sortedFlag = useMemo(() => isJobDraftsSorted(jobDrafts), [jobDrafts])

  const maxValidGpus = validation.parsedCluster.gpus_per_worker ?? LIMITS.gpus_per_worker.max

  const fitTargetOptions = useMemo(() => {
    const options: Array<{ value: string; label: string; invalid?: boolean }> = [
      { value: '0', label: '0 · 均匀分布' },
    ]
    for (let i = 1; i <= maxValidGpus; i += 1) {
      options.push({ value: String(i), label: `${i} 卡目标` })
    }
    const hasCurrent = options.some((opt) => opt.value === fitTargetDraft)
    if (!hasCurrent) {
      const parsed = parseStrictInt(fitTargetDraft)
      options.push({
        value: fitTargetDraft,
        label:
          parsed !== null
            ? `${parsed} 卡（超出上限 1～${maxValidGpus}）`
            : `${fitTargetDraft || '空'}（无效）`,
        invalid: true,
      })
    }
    return options
  }, [fitTargetDraft, maxValidGpus])

  const clusterCapacitySummary = useMemo(() => {
    const c = validation.parsedCluster
    if (
      c.worker_count === undefined ||
      c.gpus_per_worker === undefined ||
      c.worker_cpu_millicores === undefined ||
      c.worker_memory_mb === undefined ||
      c.worker_concurrency === undefined
    ) {
      return null
    }
    return {
      totalGpus: c.worker_count * c.gpus_per_worker,
      totalCpu: c.worker_count * c.worker_cpu_millicores,
      totalMemory: c.worker_count * c.worker_memory_mb,
      totalConcurrency: c.worker_count * c.worker_concurrency,
    }
  }, [validation.parsedCluster])

  const focusFieldByKey = useCallback((fieldKey: string) => {
    const el = fieldRegistryRef.current.get(fieldKey)
    if (!el) {
      return
    }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.focus()
    if (el instanceof HTMLInputElement) {
      el.select()
    }
  }, [])

  const handleCancel = useCallback(
    (event: SyntheticEvent<HTMLDialogElement>) => {
      event.preventDefault()
      onClose()
    },
    [onClose],
  )

  const handleReset = useCallback(() => {
    setClusterDraft(toClusterDraft(initial.cluster))
    setFitTargetDraft(String(initial.fit_target))
    setJobDrafts(buildInitialJobs(initial))
    setRecentRowKey(null)
  }, [initial, buildInitialJobs])

  const handleClusterChange = useCallback((field: ClusterField, value: string) => {
    setClusterDraft((prev) => ({ ...prev, [field]: value }))
  }, [])

  const handleJobFieldChange = useCallback(
    (rowKey: string, field: JobEditableField, value: string) => {
      setJobDrafts((prev) =>
        prev.map((row) => (row.rowKey === rowKey ? { ...row, [field]: value } : row)),
      )
    },
    [],
  )

  const handleSortNow = useCallback(() => {
    setJobDrafts((prev) => (isJobDraftsSorted(prev) ? prev : sortJobDrafts(prev)))
  }, [])

  const handleAddJob = useCallback(() => {
    if (jobDrafts.length >= LIMITS.job_count.max) {
      return
    }
    const newId = allocateNextJobId(jobDrafts)
    const rowKey = nextRowKey()
    let maxArrival = 0
    for (const row of jobDrafts) {
      const a = parseStrictInt(row.arrival_time)
      if (a !== null && a >= LIMITS.arrival_time.min && a <= LIMITS.arrival_time.max) {
        if (a > maxArrival) {
          maxArrival = a
        }
      }
    }
    const maxGpu = validation.parsedCluster.gpus_per_worker ?? 1
    const maxCpu = validation.parsedCluster.worker_cpu_millicores ?? 4000
    const maxMem = validation.parsedCluster.worker_memory_mb ?? 8192

    const created: JobDraft = {
      rowKey,
      id: newId,
      arrival_time: String(maxArrival),
      duration_seconds: '60',
      gpu_count: String(Math.max(1, Math.min(1, maxGpu))),
      cpu_millicores: String(Math.max(1, Math.min(4000, maxCpu))),
      memory_mb: String(Math.max(1, Math.min(8192, maxMem))),
      priority: '50',
    }
    pendingFocusKeyRef.current = `job.${rowKey}.arrival_time`
    setRecentRowKey(rowKey)
    setJobDrafts((prev) => sortJobDrafts([...prev, created]))
  }, [jobDrafts, nextRowKey, validation.parsedCluster])

  const handleDuplicateJob = useCallback(
    (source: JobDraft) => {
      if (jobDrafts.length >= LIMITS.job_count.max) {
        return
      }
      const newId = allocateNextJobId(jobDrafts)
      const rowKey = nextRowKey()
      const duplicated: JobDraft = {
        ...source,
        rowKey,
        id: newId,
      }
      pendingFocusKeyRef.current = `job.${rowKey}.arrival_time`
      setRecentRowKey(rowKey)
      setJobDrafts((prev) => sortJobDrafts([...prev, duplicated]))
    },
    [jobDrafts, nextRowKey],
  )

  const handleDeleteJob = useCallback((rowKey: string) => {
    setJobDrafts((prev) => {
      if (prev.length <= LIMITS.job_count.min) {
        return prev
      }
      return prev.filter((row) => row.rowKey !== rowKey)
    })
  }, [])

  const handleSubmit = useCallback(() => {
    if (!validation.scenario) {
      const firstIssue = validation.issues[0]
      if (firstIssue) {
        focusFieldByKey(firstIssue.fieldKey)
      }
      return
    }
    const s = validation.scenario
    onRun(
      initial.fit_weights &&
        !s.fit_target &&
        s.cluster.gpus_per_worker === initial.fit_weights.length
        ? { ...s, fit_weights: initial.fit_weights }
        : s,
    )
  }, [validation, focusFieldByKey, onRun])

  const handleDialogKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDialogElement>) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault()
        handleSubmit()
      }
    },
    [handleSubmit],
  )

  const firstIssue = validation.issues[0]
  const canAddOrDuplicate = jobDrafts.length < LIMITS.job_count.max
  const canDelete = jobDrafts.length > LIMITS.job_count.min

  return (
    <dialog
      ref={dialogRef}
      className="ed-dialog"
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onKeyDown={handleDialogKeyDown}
    >
      <div className="ed-shell">
        <header className="ed-header">
          <div className="ed-title-group">
            <h2 id={titleId} className="ed-title">
              场景编辑器
            </h2>
            {clusterCapacitySummary ? (
              <div className="ed-metrics" aria-label="集群总容量概览">
                <span className="ed-metric">
                  总计 <strong>{clusterCapacitySummary.totalGpus}</strong> 卡
                </span>
                <span className="ed-metric-sep" aria-hidden="true">
                  /
                </span>
                <span className="ed-metric">
                  <strong>{formatNumber(clusterCapacitySummary.totalCpu)}</strong> m CPU
                </span>
                <span className="ed-metric-sep" aria-hidden="true">
                  /
                </span>
                <span className="ed-metric">
                  <strong>{formatNumber(clusterCapacitySummary.totalMemory)}</strong> MB 内存
                </span>
                <span className="ed-metric-sep" aria-hidden="true">
                  /
                </span>
                <span className="ed-metric">
                  总并发 <strong>{clusterCapacitySummary.totalConcurrency}</strong>
                </span>
              </div>
            ) : (
              <div className="ed-metrics ed-metrics-warn">集群参数存在异常，请先修正</div>
            )}
          </div>
          <div className="ed-header-actions">
            <button
              type="button"
              className="ed-btn ed-btn-ghost"
              onClick={handleReset}
              title="恢复为打开前的初始场景"
            >
              <RotateCcw size={14} aria-hidden="true" />
              <span>恢复初始</span>
            </button>
            <button
              type="button"
              className="ed-icon-btn ed-close-btn"
              onClick={onClose}
              aria-label="关闭场景编辑器"
              title="关闭 (Esc)"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        <section className="ed-section ed-cluster-section" aria-label="集群与放置策略配置">
          <div className="ed-section-head">
            <span className="ed-section-title">
              <Server size={14} aria-hidden="true" />
              <span>集群规格与放置策略</span>
            </span>
            <span className="ed-section-hint">单任务资源需求须可被单个工作节点容纳</span>
          </div>

          <div className="ed-cluster-grid">
            <div className="ed-field">
              <label className="ed-label" htmlFor={`${fieldPrefix}-worker-count`}>
                <span>节点数</span>
                <span className="ed-range">1～16</span>
              </label>
              <div
                className={`ed-input-wrap${
                  validation.clusterErrors.worker_count ? ' ed-invalid' : ''
                }`}
              >
                <input
                  id={`${fieldPrefix}-worker-count`}
                  ref={(el) => {
                    firstInputRef.current = el
                    registerField('cluster.worker_count')(el)
                  }}
                  className="ed-input"
                  type="text"
                  inputMode="numeric"
                  spellCheck={false}
                  autoComplete="off"
                  value={clusterDraft.worker_count}
                  onChange={(e) => handleClusterChange('worker_count', e.target.value)}
                  aria-invalid={Boolean(validation.clusterErrors.worker_count)}
                />
                <span className="ed-unit">台</span>
              </div>
              {validation.clusterErrors.worker_count ? (
                <span className="ed-field-err">{validation.clusterErrors.worker_count}</span>
              ) : null}
            </div>

            <div className="ed-field">
              <label className="ed-label" htmlFor={`${fieldPrefix}-gpus`}>
                <span>每机卡数</span>
                <span className="ed-range">1～16</span>
              </label>
              <div
                className={`ed-input-wrap${
                  validation.clusterErrors.gpus_per_worker ? ' ed-invalid' : ''
                }`}
              >
                <input
                  id={`${fieldPrefix}-gpus`}
                  ref={registerField('cluster.gpus_per_worker')}
                  className="ed-input"
                  type="text"
                  inputMode="numeric"
                  spellCheck={false}
                  autoComplete="off"
                  value={clusterDraft.gpus_per_worker}
                  onChange={(e) => handleClusterChange('gpus_per_worker', e.target.value)}
                  aria-invalid={Boolean(validation.clusterErrors.gpus_per_worker)}
                />
                <span className="ed-unit">卡</span>
              </div>
              {validation.clusterErrors.gpus_per_worker ? (
                <span className="ed-field-err">{validation.clusterErrors.gpus_per_worker}</span>
              ) : null}
            </div>

            <div className="ed-field">
              <label className="ed-label" htmlFor={`${fieldPrefix}-cpu`}>
                <span>单机 CPU</span>
                <span className="ed-range">1～512000</span>
              </label>
              <div
                className={`ed-input-wrap${
                  validation.clusterErrors.worker_cpu_millicores ? ' ed-invalid' : ''
                }`}
              >
                <input
                  id={`${fieldPrefix}-cpu`}
                  ref={registerField('cluster.worker_cpu_millicores')}
                  className="ed-input"
                  type="text"
                  inputMode="numeric"
                  spellCheck={false}
                  autoComplete="off"
                  value={clusterDraft.worker_cpu_millicores}
                  onChange={(e) => handleClusterChange('worker_cpu_millicores', e.target.value)}
                  aria-invalid={Boolean(validation.clusterErrors.worker_cpu_millicores)}
                />
                <span className="ed-unit">m</span>
              </div>
              {validation.clusterErrors.worker_cpu_millicores ? (
                <span className="ed-field-err">
                  {validation.clusterErrors.worker_cpu_millicores}
                </span>
              ) : null}
            </div>

            <div className="ed-field">
              <label className="ed-label" htmlFor={`${fieldPrefix}-mem`}>
                <span>单机内存</span>
                <span className="ed-range">1～1048576</span>
              </label>
              <div
                className={`ed-input-wrap${
                  validation.clusterErrors.worker_memory_mb ? ' ed-invalid' : ''
                }`}
              >
                <input
                  id={`${fieldPrefix}-mem`}
                  ref={registerField('cluster.worker_memory_mb')}
                  className="ed-input"
                  type="text"
                  inputMode="numeric"
                  spellCheck={false}
                  autoComplete="off"
                  value={clusterDraft.worker_memory_mb}
                  onChange={(e) => handleClusterChange('worker_memory_mb', e.target.value)}
                  aria-invalid={Boolean(validation.clusterErrors.worker_memory_mb)}
                />
                <span className="ed-unit">MB</span>
              </div>
              {validation.clusterErrors.worker_memory_mb ? (
                <span className="ed-field-err">{validation.clusterErrors.worker_memory_mb}</span>
              ) : null}
            </div>

            <div className="ed-field">
              <label className="ed-label" htmlFor={`${fieldPrefix}-conc`}>
                <span>单机并发</span>
                <span className="ed-range">1～64</span>
              </label>
              <div
                className={`ed-input-wrap${
                  validation.clusterErrors.worker_concurrency ? ' ed-invalid' : ''
                }`}
              >
                <input
                  id={`${fieldPrefix}-conc`}
                  ref={registerField('cluster.worker_concurrency')}
                  className="ed-input"
                  type="text"
                  inputMode="numeric"
                  spellCheck={false}
                  autoComplete="off"
                  value={clusterDraft.worker_concurrency}
                  onChange={(e) => handleClusterChange('worker_concurrency', e.target.value)}
                  aria-invalid={Boolean(validation.clusterErrors.worker_concurrency)}
                />
                <span className="ed-unit">个</span>
              </div>
              {validation.clusterErrors.worker_concurrency ? (
                <span className="ed-field-err">{validation.clusterErrors.worker_concurrency}</span>
              ) : null}
            </div>

            <div className="ed-field">
              <label className="ed-label" htmlFor={`${fieldPrefix}-fit`}>
                <span>放置目标</span>
                <span className="ed-range">0 或 1～{maxValidGpus}</span>
              </label>
              <div
                className={`ed-input-wrap ed-select-wrap${
                  validation.fitTargetError ? ' ed-invalid' : ''
                }`}
              >
                <select
                  id={`${fieldPrefix}-fit`}
                  ref={registerField('fit_target')}
                  className="ed-select"
                  value={fitTargetDraft}
                  onChange={(e) => setFitTargetDraft(e.target.value)}
                  aria-invalid={Boolean(validation.fitTargetError)}
                >
                  {fitTargetOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {initial.fit_weights &&
                      Number(opt.value) === 0 &&
                      initial.fit_weights.length === Number(clusterDraft.gpus_per_worker)
                        ? '保留自定义权重'
                        : opt.label}
                    </option>
                  ))}
                </select>
              </div>
              {validation.fitTargetError ? (
                <span className="ed-field-err">{validation.fitTargetError}</span>
              ) : null}
            </div>
          </div>
        </section>

        <section className="ed-section ed-jobs-section" aria-label="任务队列编辑">
          <div className="ed-jobs-toolbar">
            <div className="ed-jobs-left">
              <span className="ed-section-title">
                <Layers size={14} aria-hidden="true" />
                <span>任务队列</span>
              </span>
              <span
                className={`ed-count-badge${validation.listError ? ' ed-count-badge-err' : ''}`}
              >
                {jobDrafts.length} / {LIMITS.job_count.max}
              </span>
              <span className="ed-sort-note">按到达时间升序自动排序（同秒按 ID）</span>
              {!sortedFlag ? (
                <button
                  type="button"
                  className="ed-btn ed-btn-mini"
                  onClick={handleSortNow}
                  title="立即按到达时间与 ID 重新排序"
                >
                  <ArrowUpDown size={12} aria-hidden="true" />
                  <span>立即排序</span>
                </button>
              ) : null}
            </div>

            <div className="ed-jobs-right">
              <button
                type="button"
                ref={registerField('jobs.list')}
                className="ed-btn ed-btn-accent"
                onClick={handleAddJob}
                disabled={!canAddOrDuplicate}
                title={
                  canAddOrDuplicate
                    ? '新增一条任务'
                    : `已达任务数量上限（${LIMITS.job_count.max} 条）`
                }
              >
                <Plus size={14} aria-hidden="true" />
                <span>新增任务</span>
              </button>
            </div>
          </div>

          {validation.listError ? (
            <div className="ed-list-alert" role="alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>{validation.listError}</span>
            </div>
          ) : null}

          <div className="ed-table-wrap">
            <table className="ed-table">
              <colgroup>
                <col className="ed-col-id" />
                <col className="ed-col-arrival" />
                <col className="ed-col-duration" />
                <col className="ed-col-gpu" />
                <col className="ed-col-cpu" />
                <col className="ed-col-mem" />
                <col className="ed-col-prio" />
                <col className="ed-col-ops" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">
                    <span>ID</span>
                    <span className="ed-th-sub">只读</span>
                  </th>
                  <th scope="col">
                    <span>到达时间</span>
                    <span className="ed-th-sub">0～86400 s</span>
                  </th>
                  <th scope="col">
                    <span>运行时长</span>
                    <span className="ed-th-sub">1～86400 s</span>
                  </th>
                  <th scope="col">
                    <span>GPU</span>
                    <span className="ed-th-sub">1～{maxValidGpus} 卡</span>
                  </th>
                  <th scope="col">
                    <span>CPU</span>
                    <span className="ed-th-sub">1～512000 m</span>
                  </th>
                  <th scope="col">
                    <span>内存</span>
                    <span className="ed-th-sub">1～1048576 MB</span>
                  </th>
                  <th scope="col">
                    <span>优先级</span>
                    <span className="ed-th-sub">0～100</span>
                  </th>
                  <th scope="col" className="ed-th-ops">
                    <span>操作</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {jobDrafts.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="ed-empty-cell">
                      当前没有任务，请点击右上角“新增任务”添加（至少 1 条，最多 64 条）。
                    </td>
                  </tr>
                ) : (
                  jobDrafts.map((row) => {
                    const rErr = validation.rowErrors[row.rowKey]
                    const hasRowError = Boolean(rErr)
                    const isRecent = recentRowKey === row.rowKey

                    return (
                      <tr
                        key={row.rowKey}
                        className={`ed-row${hasRowError ? ' ed-row-err' : ''}${
                          isRecent ? ' ed-row-recent' : ''
                        }`}
                      >
                        <td className="ed-td-id">
                          <span
                            className={`ed-id-pill${rErr?.id ? ' ed-id-pill-err' : ''}`}
                            title="任务 ID（1～99999，不可修改）"
                          >
                            #{row.id}
                          </span>
                          {rErr?.id ? <span className="ed-cell-err">{rErr.id}</span> : null}
                        </td>

                        <td>
                          <input
                            ref={registerField(`job.${row.rowKey}.arrival_time`)}
                            className={`ed-cell-input${rErr?.arrival_time ? ' ed-invalid' : ''}`}
                            type="text"
                            inputMode="numeric"
                            spellCheck={false}
                            autoComplete="off"
                            aria-label={`任务 ${row.id} 到达时间（秒）`}
                            aria-invalid={Boolean(rErr?.arrival_time)}
                            value={row.arrival_time}
                            onChange={(e) =>
                              handleJobFieldChange(row.rowKey, 'arrival_time', e.target.value)
                            }
                            onBlur={handleSortNow}
                          />
                          {rErr?.arrival_time ? (
                            <span className="ed-cell-err">{rErr.arrival_time}</span>
                          ) : null}
                        </td>

                        <td>
                          <input
                            ref={registerField(`job.${row.rowKey}.duration_seconds`)}
                            className={`ed-cell-input${
                              rErr?.duration_seconds ? ' ed-invalid' : ''
                            }`}
                            type="text"
                            inputMode="numeric"
                            spellCheck={false}
                            autoComplete="off"
                            aria-label={`任务 ${row.id} 运行时长（秒）`}
                            aria-invalid={Boolean(rErr?.duration_seconds)}
                            value={row.duration_seconds}
                            onChange={(e) =>
                              handleJobFieldChange(row.rowKey, 'duration_seconds', e.target.value)
                            }
                          />
                          {rErr?.duration_seconds ? (
                            <span className="ed-cell-err">{rErr.duration_seconds}</span>
                          ) : null}
                        </td>

                        <td>
                          <input
                            ref={registerField(`job.${row.rowKey}.gpu_count`)}
                            className={`ed-cell-input${rErr?.gpu_count ? ' ed-invalid' : ''}`}
                            type="text"
                            inputMode="numeric"
                            spellCheck={false}
                            autoComplete="off"
                            aria-label={`任务 ${row.id} GPU 卡数`}
                            aria-invalid={Boolean(rErr?.gpu_count)}
                            value={row.gpu_count}
                            onChange={(e) =>
                              handleJobFieldChange(row.rowKey, 'gpu_count', e.target.value)
                            }
                          />
                          {rErr?.gpu_count ? (
                            <span className="ed-cell-err">{rErr.gpu_count}</span>
                          ) : null}
                        </td>

                        <td>
                          <input
                            ref={registerField(`job.${row.rowKey}.cpu_millicores`)}
                            className={`ed-cell-input${rErr?.cpu_millicores ? ' ed-invalid' : ''}`}
                            type="text"
                            inputMode="numeric"
                            spellCheck={false}
                            autoComplete="off"
                            aria-label={`任务 ${row.id} CPU 毫核`}
                            aria-invalid={Boolean(rErr?.cpu_millicores)}
                            value={row.cpu_millicores}
                            onChange={(e) =>
                              handleJobFieldChange(row.rowKey, 'cpu_millicores', e.target.value)
                            }
                          />
                          {rErr?.cpu_millicores ? (
                            <span className="ed-cell-err">{rErr.cpu_millicores}</span>
                          ) : null}
                        </td>

                        <td>
                          <input
                            ref={registerField(`job.${row.rowKey}.memory_mb`)}
                            className={`ed-cell-input${rErr?.memory_mb ? ' ed-invalid' : ''}`}
                            type="text"
                            inputMode="numeric"
                            spellCheck={false}
                            autoComplete="off"
                            aria-label={`任务 ${row.id} 内存（MB）`}
                            aria-invalid={Boolean(rErr?.memory_mb)}
                            value={row.memory_mb}
                            onChange={(e) =>
                              handleJobFieldChange(row.rowKey, 'memory_mb', e.target.value)
                            }
                          />
                          {rErr?.memory_mb ? (
                            <span className="ed-cell-err">{rErr.memory_mb}</span>
                          ) : null}
                        </td>

                        <td>
                          <input
                            ref={registerField(`job.${row.rowKey}.priority`)}
                            className={`ed-cell-input${rErr?.priority ? ' ed-invalid' : ''}`}
                            type="text"
                            inputMode="numeric"
                            spellCheck={false}
                            autoComplete="off"
                            aria-label={`任务 ${row.id} 优先级`}
                            aria-invalid={Boolean(rErr?.priority)}
                            value={row.priority}
                            onChange={(e) =>
                              handleJobFieldChange(row.rowKey, 'priority', e.target.value)
                            }
                          />
                          {rErr?.priority ? (
                            <span className="ed-cell-err">{rErr.priority}</span>
                          ) : null}
                        </td>

                        <td className="ed-td-ops">
                          <div className="ed-row-ops">
                            <button
                              type="button"
                              className="ed-icon-btn"
                              onClick={() => handleDuplicateJob(row)}
                              disabled={!canAddOrDuplicate}
                              aria-label={`复制任务 #${row.id}`}
                              title={
                                canAddOrDuplicate
                                  ? `复制任务 #${row.id}`
                                  : `已达上限 ${LIMITS.job_count.max} 条`
                              }
                            >
                              <Copy size={13} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="ed-icon-btn ed-icon-btn-danger"
                              onClick={() => handleDeleteJob(row.rowKey)}
                              disabled={!canDelete}
                              aria-label={`删除任务 #${row.id}`}
                              title={canDelete ? `删除任务 #${row.id}` : '至少保留 1 条任务'}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        <footer className="ed-footer">
          <div className="ed-footer-status">
            {firstIssue ? (
              <button
                type="button"
                className="ed-error-summary"
                role="alert"
                onClick={() => focusFieldByKey(firstIssue.fieldKey)}
                title="点击定位到首个错误项"
              >
                <AlertCircle size={14} aria-hidden="true" />
                <span className="ed-error-count">{validation.issues.length} 项待修正</span>
                <span className="ed-error-first">{firstIssue.message}</span>
              </button>
            ) : (
              <span className="ed-ready-note">校验通过 · 按 Esc 取消，Ctrl+Enter 运行仿真</span>
            )}
          </div>

          <div className="ed-footer-actions">
            <button type="button" className="ed-btn ed-btn-secondary" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="ed-btn ed-btn-primary"
              onClick={handleSubmit}
              disabled={!validation.scenario}
            >
              <Play size={14} aria-hidden="true" />
              <span>运行仿真</span>
            </button>
          </div>
        </footer>
      </div>
    </dialog>
  )
}
