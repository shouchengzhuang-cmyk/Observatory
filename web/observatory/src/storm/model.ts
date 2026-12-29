export type Fault =
  | 'latency'
  | 'jitter'
  | 'bandwidth'
  | 'disconnect'
  | 'timeout'
  | 'reset'
  | 'crash'
  | 'heartbeat'
  | 'node'
  | 'lease'
export type Config = {
  preset: string
  seed: number
  nodes: number
  replicas: number
  slots: number
  profile: 'balanced' | 'fast' | 'mixed'
  policy: 'pack' | 'spread'
  pattern: 'constant' | 'poisson' | 'burst' | 'step' | 'mixed' | 'atlas'
  count: number
  rate: number
  concurrency: number
  input_tokens: number
  output_tokens: number
  tenants: number
  stream: boolean
  sla_ms: number
  timeout_ms: number
  speed: number
  faults: { at_ms: number; kind: Fault; replica_id: string; duration_ms: number }[]
  atlas_csv?: string | null
}
export type Catalog = {
  token: string
  engine: string
  network: string
  faults: Fault[]
  presets: { id: string; name: string; description: string; config: Config }[]
}
type Q = { p50: number | null; p95: number | null; p99: number | null }
export type Metrics = {
  total: number
  ok: number
  errors: number
  timeouts: number
  rps: number
  tokens_s: number
  goodput: number
  sla_rate: number
  error_rate: number
  timeout_rate: number
  ttft_ms: Q
  tpot_ms: Q
  itl_ms: Q
  e2e_ms: Q
  queue_ms: Q
  engine_queue_ms?: Q | null
}
export type Summary = {
  run_id: string
  experiment_id: string
  created_at: string
  preset: string
  policy: string
  status: string
  elapsed_ms: number
  observation_ms?: number | null
  load_hash: string
  metrics: Metrics
}
export type Sample = {
  elapsed_ms: number
  observation_ms?: number | null
  replicas: {
    replica_id: string
    worker_id: string
    profile: string
    status: string
    busy: number
    capacity: number
    queued: number
    completed: number
    faults: string[]
  }[]
  waiting: number
  inflight: number
  metrics: Metrics
}
export type Snapshot = Summary & {
  watermark?: number
  config: Config
  sample: Sample
  consistency: Record<string, unknown> | null
  error: string | null
  engine: string
  network: string
  atlas: {
    source: string
    provenance: object
    jobs: {
      job_id: string
      arrival_ms: number
      start_ms: number | null
      end_ms: number | null
      gpus: number
      worker_id: string | null
      reason: string | null
    }[]
    summary: object
  } | null
}
export type Entry = { seq: number; at_ms: number; kind: string; detail: Record<string, unknown> }
export type Comparison = {
  left: Summary
  right: Summary
  same_load: boolean
  delta: Record<string, number>
}
export type Action = {
  action: 'pause' | 'resume' | 'stop' | 'inject' | 'scale'
  kind?: Fault
  replica_id?: string
  duration_ms?: number
  replicas?: number
}

export const faultNames: Record<Fault, string> = {
  latency: '链路延迟',
  jitter: '时延抖动',
  bandwidth: '带宽限制',
  disconnect: '断连',
  timeout: '超时',
  reset: '连接重置',
  crash: '副本崩溃',
  heartbeat: '心跳丢失',
  node: '节点失效',
  lease: '租约过期',
}
// Older archives used recovery for withdrawal before the health check.
export const displayKind = (e: Entry) =>
  e.kind === 'recovery' && e.detail.verified === false ? 'heal' : e.kind

export const states: Record<string, string> = {
  starting: '启动中',
  running: '运行中',
  paused: '暂停中',
  stopping: '停止中',
  completed: '已完成',
  stopped: '已停止',
  failed: '失败',
  interrupted: '已中断',
  fault: '故障',
  ready: '就绪',
  offline: '离线',
  run: '运行',
  arrival: '到达',
  route: '调度',
  retry: '重选',
  request: '请求',
  recovery: '恢复',
  heal: '待核验',
  placement: '放置',
  lease: '租约',
  scale: '扩缩容',
  consistency: '一致性',
  baseline: '基线',
  engine: '引擎',
  gateway: '网关',
  replica: '副本',
  action: '操作',
  released: '已回收',
}
export const active = (s?: Summary) =>
  !!s && ['running', 'starting', 'paused', 'stopping'].includes(s.status)
export const fmt = (n: number | null | undefined, d = 1) =>
  n == null || !Number.isFinite(n) ? '—' : Number(n.toFixed(d)).toString()
export const seconds = (n: number) => (n > 0 && n < 5 ? fmt(n, 3) + ' ms' : fmt(n / 1000, 2) + ' s')
export const label = (s: Summary) =>
  s.preset +
  ' · ' +
  s.policy +
  ' · ' +
  new Date(s.created_at).toLocaleString('zh-CN', { hour12: false }) +
  ' · ' +
  s.run_id.slice(-6)
export const url = (id: string) => '/runs/' + encodeURIComponent(id)
export const message = (error: unknown) => (error instanceof Error ? error.message : '未能取得响应')
export async function api<T>(
  path: string,
  signal?: AbortSignal,
  write?: { token: string; body: Action | Config },
): Promise<T> {
  const timeout = AbortSignal.timeout(write ? 30000 : 12000)
  let response: Response
  try {
    response = await fetch('/api/storm' + path, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      ...(write
        ? {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Storm-Token': write.token,
              'X-Action-Id': crypto.randomUUID(),
            },
            body: JSON.stringify(write.body),
          }
        : {}),
    })
  } catch {
    throw new Error(
      write ? '操作未确认，请同步状态后再试。' : '控制服务连接失败，请检查 STORM 进程。',
    )
  }
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    const detail = data?.detail
    const msg = Array.isArray(detail)
      ? detail
          .slice(0, 4)
          .map((e) => [e.loc?.join('.'), e.msg].join(' '))
          .join(' · ')
      : detail
    throw new Error(
      String(typeof msg === 'string' ? msg : '请求未完成').slice(0, 280) +
        ' (' +
        response.status +
        ')',
    )
  }
  if (!data) throw new Error('响应无效，请确认当前为 STORM 入口。')
  return data
}
export function safeJson(value: unknown) {
  return JSON.stringify(
    value,
    (k, v) =>
      /(?:secret|token$|authorization|password|api[_-]?key|credential|cookie|prompt|atlas_csv)/i.test(
        k,
      )
        ? undefined
        : v,
    2,
  )
}
