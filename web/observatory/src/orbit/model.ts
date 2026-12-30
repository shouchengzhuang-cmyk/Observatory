export type Policy = {
  policy: string
  version: number
  mode: string
  scope: string
  writable: boolean
  history: {
    version: number
    policy: string
    previous_policy: string
    operation: string
    request_id: string
    experiment_id: string
    snapshot_digest: string
    created_at: string
  }[]
}

const eventNames: Record<string, string> = {
  JOB_ARRIVAL: '任务到达',
  JOB_START: '开始执行',
  JOB_COMPLETE: '任务完成',
  JOB_REJECT: '未能放置',
  JOB_PREEMPT: '抢占',
  JOB_CHECKPOINT_COMPLETE: '检查点完成',
  JOB_RESTART: '重新启动',
  JOB_RESUME: '恢复执行',
  NODE_FAIL: '节点故障',
  NODE_RECOVER: '节点恢复',
  NODE_JOIN: '节点加入',
  NODE_DRAIN: '节点排空',
  ELASTIC_SCALE_UP: '弹性扩容',
  ELASTIC_SCALE_DOWN: '弹性缩容',
  CAPACITY_REVOKE: '容量撤回',
  CAPACITY_RETURN: '容量恢复',
}
export const eventName = (value: string) => (Object.hasOwn(eventNames, value) ? eventNames[value] : value)

export type Status = {
  mode: 'demo' | 'connected'
  requires_key?: boolean
  mini: boolean
  lab: boolean
  version: string
  policy: Policy | null
  scenarios: { id: string; name: string; policies: string[] }[]
  problem?: string
}

export type SnapshotEntry = {
  id: string
  created_at: string
  online: boolean
  source: string
  digest: string
  workers: number
  tasks: number
  version: number | null
}

type Device = {
  id?: string
  kind?: string
  vendor?: string
  model?: string
  memory_total_mb: number
  memory_free_mb?: number | null
  health?: string
  healthy?: boolean
  allocated?: boolean
  fake?: boolean
}

type Worker = {
  id: string
  status?: string
  schedulable?: boolean
  concurrency?: number
  running_tasks?: number
  overcommitted?: boolean
  cpu_allocatable_millicores?: number
  reserved_cpu_millicores?: number
  memory_allocatable_mb?: number
  reserved_memory_mb?: number
  topology?: Record<string, string>
  gpu_devices: Device[]
}

type Task = {
  id: string
  status?: string
  cpu_millicores?: number
  memory_mb?: number
  gpu_count?: number
  gpu_memory_mb?: number
  priority?: number
  arrival_time?: string | number
  queued_at?: string | null
  duration_seconds?: number
  duration_source?: string
  timeout_seconds?: number
}

export type Capture = {
  id: string
  created_at: string
  online: boolean
  base_id?: string
  history_digest?: string
  quality: { missing: string[]; filtered: string[]; approximations: string[] }
  impaired?: Replay
  recovered?: Replay
  snapshot: {
    contract_version: string
    snapshot_id?: string
    captured_at?: string
    exported_at?: string
    producer?: string
    source?: string
    digest?: string
    policy?: Pick<Policy, 'policy' | 'version' | 'mode'> & {
      aging_interval_seconds?: number
    }
    workers: Worker[]
    tasks: Task[]
    quality?: {
      missing: string[]
      filtered: string[]
      approximations: string[]
    }
  }
  events?: HistoryEvent[]
}

export type HistoryEvent =
  | {
      event: 'o6'
      time: string
      health: string
      memory_free_mb: number
      utilization_pct: number | null
    }
  | { event: 'offline' | 'online'; time: string; worker: string }
  | {
      event: 'fault' | 'recovery'
      time: string
      at_ms: number
      kind: string
      fault_id: string
      run_id: string
      worker?: string
      verified?: boolean
      recovery_ms?: number | null
    }

export type Source = 'snapshot' | 'synthetic' | 'scenario' | 'trace'
export type Options = {
  goal: 'throughput' | 'latency' | 'fairness' | 'utilization' | 'custom'
  weights?: Record<string, number>
  constraints?: Record<string, number>
}
export type Params = {
  nodes?: number
  gpus_per_node?: number
  jobs?: number
  tenants?: number
  topology?: string
  profile?: string
  jitter?: number
  fault_node?: string | null
  fault_at?: number
  recover_at?: number
}
export type Trial = {
  source: Source
  snapshot_id?: string
  scenario?: string
  policies: string[]
  seeds: number[]
  params: Params
  timeout_seconds?: number
  options?: Options
}
export type Metrics = Record<string, number | null>
export type Job = {
  id: string
  queue_order?: number
  rejected?: Record<string, string>
  score?: number[]
  tenant: string
  arrival: number
  start?: number | null
  end?: number | null
  wait?: number | null
  jct?: number | null
  nodes: string[]
  gpu_count: number
  reason?: string
  segments?: { node: string; start: number; end: number; gpu_count: number }[]
}
export type Result = {
  policy: string
  seed: number
  scenario_digest: string
  mapping_fidelity: 'exact_mini_batch' | 'lab_research_only'
  metrics: Metrics
  jobs: Job[]
  timeline?: {
    node: string
    start: number
    end: number
    used: number
    capacity: number
  }[]
  trace: {
    time: number
    event: string
    job_id?: string | null
    nodes: string[]
    reason?: string | null
    gpu_device_ids?: string[]
    rejected?: Record<string, string>
  }[]
  tenants: {
    id: string
    submitted: number
    completed: number
    mean_wait: number | null
  }[]
}
type Impact = { metric: string; candidate: number; baseline: number }

export type Rating = {
  baseline: string
  goal?: Options['goal']
  weights?: Record<string, number>
  constraints?: {
    requested?: Record<string, number | null>
    effective?: Record<string, number | null>
  }
  boundaries?: {
    single_tenant?: boolean
    fairness_discriminative?: boolean
    sla_available?: boolean
  }
  recommended: string | null
  pareto: string[]
  ranking: {
    policy: string
    score: number | null
    eligible: boolean
    reasons: string[]
    metrics: Metrics
    metric_contributions?: Metrics
    vs_baseline?: { gains: Impact[]; costs: Impact[] }
    task_impact?: {
      compared_jobs: number
      job_level_available: boolean
      wait_improved_jobs: number
      wait_regressed_jobs: number
      max_wait_increase: number | null
    }
    stability?: {
      paired_scenarios: number
      win_scenarios: number
      tie_scenarios: number
      loss_scenarios: number
      score_std: number | null
    }
  }[]
}
export type Preview = {
  current: string
  candidate: string
  version: number
  scope: string
}
export type Shadow = {
  evidence_kind: 'SHADOW'
  version: number
  candidate: string
  decisions: {
    task_id: string
    current_worker: string | null
    candidate_worker: string | null
    current_gpu_device_ids: string[]
    candidate_gpu_device_ids: string[]
    rejected: Record<string, string>
  }[]
}
export type Replay = {
  evidence_kind: 'FAKE_RUNTIME'
  clock_retries?: number
  policy: string
  version: number
  workload_digest: string
  elapsed_seconds: number
  completed: number
  submitted: number
  active_reservations?: number
  placements: {
    id: number
    worker: string | null
    wait: number | null
    jct: number | null
  }[]
  metrics: Metrics
  comparison: {
    match_rate: number | null
    mean_wait_delta: number | null
    regressed: boolean | null
    notes: string[]
  } | null
}
export type Action = { created_at: string } & (
  | { kind: 'preview'; data: Preview }
  | { kind: 'shadow'; data: Shadow }
  | {
      kind: 'apply'
      data: Pick<Policy, 'policy' | 'version'> & { previous_policy: string }
    }
  | {
      kind: 'rollback'
      data: Pick<Policy, 'policy' | 'version'> & { previous_policy: string }
    }
  | { kind: 'replay'; data: Replay }
  | {
      kind: 'fault'
      data: {
        id?: string
        events?: HistoryEvent[]
        impaired?: Replay
        recovered?: Replay
      }
    }
)

export type Experiment = {
  id: string
  status: keyof typeof states
  created_at: string
  updated_at: string
  request: Trial
  progress: {
    completed: number
    total: number
    policy?: string
    seed?: number
  }
  logs: string[]
  error?: { code: string; message: string } | null
  result?: {
    contract_version: string
    evidence_kind: 'SIMULATED'
    manifest: {
      engine_version: string
      input_digest: string
      source: string
      seeds: number[]
      policies: string[]
    }
    limitations: string[]
    results: Result[]
  } | null
  rating?: Rating | null
  baseline: string
  applicable: string[]
  actions: Action[]
}

export const states = {
  queued: '排队中',
  running: '运行中',
  succeeded: '已完成',
  failed: '执行失败',
  cancelled: '已取消',
  interrupted: '已中断',
  timed_out: '已超时',
}
export const sources = {
  snapshot: '集群快照',
  synthetic: '合成工作负载',
  scenario: 'Lab 研究场景',
  trace: 'Alibaba PAI 轨迹',
}
const names: Record<string, string> = {
  'mini-binpack': '紧凑 · Mini',
  'mini-spread': '分散 · Mini',
  binpack: '紧凑',
  spread: '分散',
  fifo: '先进先出',
  topology: '拓扑感知',
  backfill: '预留回填',
  preemptive: '优先级抢占',
  'prefer-nvidia': '优先 NVIDIA',
  'prefer-ascend': '优先 Ascend',
  'fairshare-no-borrow': '固定份额',
  'fairshare-borrow': '份额借用',
  'fairshare-reclaim': '借用与回收',
  drf: '主导资源公平',
  'historical-drf': '历史 DRF',
}
export const label = (policy: string) => (Object.hasOwn(names, policy) ? names[policy] : policy)
export const miniPolicy = (name: string) => name.replace(/^mini-/, '')
export const active = (run?: Experiment) => run?.status === 'queued' || run?.status === 'running'
export const v3 = (s?: Capture) =>
  s?.snapshot.contract_version === 'mini-ai-cloud.gpu-scheduler-lab/v3'
export const trialUrl = (id: string) => '/experiments/' + encodeURIComponent(id)
export const captureUrl = (id: string) => '/snapshots/' + encodeURIComponent(id)
export const stamp = (time: string) =>
  new Date(time).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
export const short = (id: string) => id.slice(0, 8)
export const captureName = (s: SnapshotEntry) =>
  stamp(s.created_at) + ' · ' + s.workers + ' 节点 / ' + s.tasks + ' 任务 · ' + short(s.id)
export const numeric = (n?: number | null): n is number => n != null && Number.isFinite(n)
export function fmt(n?: number | null, digits = 3) {
  if (!numeric(n)) return '—'
  if (n !== 0 && Math.abs(n) < 0.5 * 10 ** -digits) return n.toExponential(2)
  return Number(n.toFixed(digits)).toLocaleString('zh-CN', {
    maximumFractionDigits: digits,
  })
}
export const pct = (n?: number | null) => (numeric(n) ? fmt(n * 100, 2) + '%' : '—')
export const delta = (a?: number | null, b?: number | null) =>
  numeric(a) && numeric(b) ? a - b : null
export const signed = (n?: number | null) => (numeric(n) && n > 0 ? '+' + fmt(n) : fmt(n))
export const message = (e: unknown) => (e instanceof Error ? e.message : '请求未完成，请刷新状态。')

const base = '/orbit/v1'
let projectKey = ''
export function setProjectKey(key: string) {
  projectKey = key
}
async function request(path: string, body?: object | string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(body ? 180_000 : 30_000)
  let response: Response
  try {
    response = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      mode: 'same-origin',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        'X-Orbit': '1',
        ...(projectKey ? { 'X-API-Key': projectKey } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: typeof body === 'string' ? body : body && JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  } catch {
    throw new Error(
      body ? '未收到操作结果，请先刷新状态，核对记录后再重试。' : '连接中断，请检查 ORBIT 服务。',
    )
  }
  if (!response.ok) {
    const problem = (await response.json().catch(() => null))?.error
    const reason =
      typeof problem?.message === 'string' ? problem.message.slice(0, 400) : '服务暂时不可用'
    throw new Error(String(problem?.code ?? 'HTTP ' + response.status) + ' · ' + reason)
  }
  return response
}
export async function api<T>(
  path: string,
  body?: object | string,
  signal?: AbortSignal,
): Promise<T> {
  const response = await request(path, body, signal)
  const data = await response.json().catch(() => null)
  if (!data || typeof data !== 'object') throw new Error('响应格式不兼容，请核对三仓版本。')
  return data
}
function save(name: string, data: Blob) {
  const url = URL.createObjectURL(data)
  const a = document.createElement('a')
  a.download = name
  a.href = url
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export async function jsonFile(name: string, path: string) {
  const response = await request(path)
  save(name + '.json', await response.blob())
}
export async function report(id: string) {
  const response = await request(trialUrl(id) + '/report')
  save('ORBIT-' + id + '.md', await response.blob())
}
