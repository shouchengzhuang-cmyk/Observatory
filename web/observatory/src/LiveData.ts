import { useEffect, useState } from 'react'

export type Identity = { project_id: string; role: string | null; kind: string }
export type Project = { id: string; name: string }
export type Page<T> = { items: T[]; pagination: { total: number; next_cursor: string | null } }
export type Health = { status: string; checks: Record<string, string> | null }
export type Worker = {
  id: string
  status: string
  hostname: string
  node_name: string | null
  gpu_count: number
  reserved_gpus: number
  gpu_model: string | null
  running_tasks: number
  concurrency: number
  runtime_types: string[]
  last_heartbeat_at: string
  overcommitted: boolean
  drain_reason: string | null
  reserved_cpu: number
  cpu_allocatable_millicores: number
  cpu_total_millicores: number
  reserved_memory_mb: number
  memory_allocatable_mb: number
  memory_total_mb: number
  inventory_generation: number
  inventory_updated_at: string
  labels: Record<string, string>
  taints: Array<Record<string, unknown>>
  worker_session_id: string
}
export type Task = {
  id: string
  project_id: string
  status: string
  gpu_count: number
  gpu_model: string | null
  runtime_type: string
  queued_at: string | null
  assigned_at: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  worker_id: string | null
  execution_id: string | null
  lease_expires_at: string | null
  cpu_millicores: number
  memory_limit_mb: number
  gpu_memory_mb: number
  gpu_device_ids: string[]
  selected_model: string | null
  allocation_authority: string | null
  priority: number
  retry_count: number
  recovery_count: number
  preemption_count: number
  max_retries: number
  next_attempt_at: string | null
  unschedulable_reason: string | null
  error_code: string | null
  failure_category: string | null
  error_message: string | null
  version: number
  image: string
  exit_code: number | null
  labels: Record<string, string>
}
export type Service = {
  id: string
  project_id: string
  name: string
  model: string
  status: string
  generation: number
  runtime: string
  runtime_type: string
  healthy_replicas: number
  actual_replicas: number
  desired_replicas: number
  updated_at: string
  scheduling_reason: string | null
  error_message: string | null
  cpu_millicores: number
  memory_mb: number
  gpu_count: number
  tensor_parallel_size: number
}
export type Quota = {
  project_id: string
  limits: Record<string, number | string | null>
  state: Record<string, number | string>
}

export const apiRoot = new URL('../', window.location.href)
export const control = !!document.querySelector('meta[name="observatory-mode"][content="control"]')
export const demo =
  control &&
  ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname) &&
  !!document.querySelector('meta[name="observatory-demo"]')

export function instant(value: string | number) {
  return new Date(
    typeof value === 'string' && !/(Z|[+-]\d\d:\d\d)$/i.test(value) ? value + 'Z' : value,
  )
}
export const time = (value: string | number) =>
  instant(value).toLocaleTimeString('zh-CN', { hour12: false })
export const dateTime = (value: string | null) =>
  value ? instant(value).toLocaleString('zh-CN', { hour12: false }) : '—'
export const number = (value: number) =>
  Number.isFinite(value) ? value.toLocaleString('zh-CN', { maximumFractionDigits: 3 }) : '—'
export const runType = (value: string) =>
  value === 'fake' ? 'Fake · 替身' : ['docker', 'kubernetes'].includes(value) ? value : '来源未知'
export const terminal = new Set(['succeeded', 'failed', 'cancelled', 'timed_out'])
export const statusNames: Record<string, string> = {
  online: '在线',
  offline: '离线',
  draining: '排空中',
  pending: '待入队',
  queued: '排队中',
  unschedulable: '暂不可调度',
  scheduling: '调度中',
  assigned: '已分配',
  preparing: '准备中',
  pulling: '拉取中',
  starting: '启动中',
  running: '运行中',
  preempting: '抢占中',
  preempted: '被抢占',
  stopping: '停止中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  timed_out: '超时',
  retrying: '重试中',
  ready: '就绪',
  degraded: '降级',
  stopped: '已停止',
  creating: '创建中',
  healthy: '健康',
  unhealthy: '异常',
  waiting: '等待中',
  unknown: '未知',
}
export const statusText = (status: string) => statusNames[status] ?? status

export class ReadError extends Error {
  constructor(readonly status: number) {
    super('HTTP ' + status)
  }
}
export const failure = (e: unknown) => {
  if (!(e instanceof ReadError)) return '连接超时或响应异常'
  if (e.status === 401) return '凭据无效或已失效，请重新连接'
  if (e.status === 403) return '权限受限'
  if (e.status === 404) return '未找到资源或当前 Mini 未启用此接口'
  if (e.status === 429) return '请求受限，稍后重试'
  return e.message
}
export type Post =
  | { action: 'start' | 'stop' | 'restart' }
  | { scenario: 'batch' | 'retry' | 'single' | 'lease' | 'stream' | 'normal' | 'missing' }
  | Record<string, never>
const lists = ['api/v1/tasks', 'api/v1/workers', 'api/v1/services']
export async function request<T>(
  path: string,
  signal: AbortSignal,
  key?: string,
  post?: Post,
): Promise<T> {
  if (post && !demo) throw new ReadError(403)
  const response = await fetch(new URL(path, apiRoot), {
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(post && path === 'observatory-demo/cpu' ? 90000 : post ? 15000 : 8000),
    ]),
    method: post ? 'POST' : 'GET',
    cache: 'no-store',
    mode: 'same-origin',
    redirect: 'error',
    credentials: 'omit',
    headers: {
      ...(key ? { 'X-API-Key': key } : {}),
      ...(post ? { 'Content-Type': 'application/json' } : {}),
    },
    body: post ? JSON.stringify(post) : undefined,
  })
  const endpoint = path.split('?')[0]
  const degraded = (endpoint === 'health' || endpoint === 'readyz') && response.status === 503
  if (!response.ok && !degraded) throw new ReadError(response.status)
  if (response.status === 204) return undefined as T
  const body = await response.json()
  if (!body || typeof body !== 'object' || (degraded && body.status !== 'degraded'))
    throw Error('Invalid response')
  if (
    (lists.includes(endpoint) || endpoint.endsWith('/logs')) &&
    !Number.isInteger(body.pagination?.total)
  )
    throw Error('Invalid page')
  if (
    endpoint.endsWith('/gateway/traces') &&
    (!Array.isArray(body.items) ||
      body.items.some(
        (t: { request_id?: string; events?: { stage: string; elapsed_ms: number }[] }) =>
          !t?.request_id ||
          !Array.isArray(t.events) ||
          t.events.some((e) => !e || typeof e.stage !== 'string' || !Number.isFinite(e.elapsed_ms)),
      ))
  )
    throw Error('Invalid gateway trace')
  if (
    endpoint.endsWith('/recovery') &&
    (typeof body.status !== 'string' ||
      !['attempts', 'events', 'outbox', 'gaps'].every((k) => Array.isArray(body[k])) ||
      (body.demo_check != null &&
        (typeof body.demo_check.execution_id !== 'string' ||
          !Number.isFinite(Date.parse(body.demo_check.checked_at)) ||
          typeof body.demo_check.renewal_accepted !== 'boolean' ||
          typeof body.demo_check.completion_accepted !== 'boolean')) ||
      body.attempts.some((a: { execution_id: string }) => !a?.execution_id) ||
      body.outbox.some((o: { id: string }) => !o?.id))
  )
    throw Error('Invalid recovery evidence')
  if (endpoint.endsWith('/timeline') && !Array.isArray(body.events)) throw Error('Invalid timeline')
  if (endpoint.endsWith('/scheduling') && !body.rejections) throw Error('Invalid scheduling')
  if (endpoint.endsWith('/logs') && !Array.isArray(body.logs)) throw Error('Invalid logs')
  if (endpoint.endsWith('/quota') && (!body.limits || !body.state)) throw Error('Invalid quota')
  if (/\/(devices|decisions|replicas)$/.test(endpoint) && !Array.isArray(body.items))
    throw Error('Invalid rows')
  if (
    endpoint.endsWith('/decisions') &&
    (!Array.isArray(body.reservations) ||
      body.items.some(
        (item: { snapshot?: { candidates: unknown[] } }) =>
          item.snapshot && !Array.isArray(item.snapshot.candidates),
      ))
  )
    throw Error('Invalid decisions')
  if (
    endpoint === 'api/v1/workers' &&
    (!Array.isArray(body.items) ||
      body.items.some(
        (w: Worker) => !Array.isArray(w.runtime_types) || !Array.isArray(w.taints) || !w.labels,
      ))
  )
    throw Error('Invalid inventory')
  return body
}
export type Session = {
  identity: Identity
  project: Project
  isolated: boolean
  generate: (prompt: string, stream: boolean, max: number, signal: AbortSignal) => Promise<Response>
  get: <T>(path: string, signal: AbortSignal) => Promise<T>
  post: <T>(path: string, data: Post) => Promise<T>
}
export type Connected = { session: Session; refresh: number }
export type Feed<T> = { path: string; data?: T; stamp?: number; error?: string }

// Merge only pages from this read. Changing totals are displayed as a partial sample.
async function pages(session: Session, path: string, signal: AbortSignal) {
  const unique = new Map<string, { id: string; project_id?: string }>()
  const cursors = new Set<string>()
  let cursor: string | null = null,
    total = 0
  do {
    const suffix: string = cursor ? '&cursor=' + encodeURIComponent(cursor) : ''
    const page: Page<{ id: string; project_id?: string }> = await session.get(
      path + '?limit=250' + suffix,
      signal,
    )
    if (!Array.isArray(page.items)) throw Error('Invalid list')
    for (const item of page.items) {
      if (!item.id || (path !== 'api/v1/workers' && item.project_id !== session.project.id))
        throw new ReadError(403)
      unique.set(item.id, item)
    }
    total = page.pagination.total
    cursor = page.pagination.next_cursor
    if (cursor && cursors.has(cursor)) throw Error('Cursor loop')
    if (cursor) cursors.add(cursor)
  } while (cursor && cursors.size < 16)
  return { items: Array.from(unique.values()), pagination: { total, next_cursor: cursor } }
}

// An obsolete response cannot replace a newer snapshot, even when a browser ignores abort().
export function useFeed<T>(
  session: Session | null,
  path: string,
  refresh: number,
  period = 5000,
): Feed<T> {
  const [state, setState] = useState<Feed<T>>({ path: '' })
  useEffect(() => {
    if (!path) {
      setState({ path: '' })
      return
    }
    let active: AbortController | undefined,
      timer: number | undefined,
      failures = 0
    const cancel = () => {
      clearTimeout(timer)
      active?.abort()
    }
    async function poll() {
      cancel()
      if (document.hidden) return
      active = new AbortController()
      const { signal } = active
      try {
        const list = lists.includes(path)
        const data = session
          ? list
            ? ((await pages(session, path, signal)) as T)
            : await session.get<T>(path, signal)
          : await request<T>(path, signal)
        if (signal.aborted) return
        failures = 0
        setState({ path, data, stamp: Date.now() })
      } catch (error) {
        if (signal.aborted) return
        failures++
        const transient =
          !(error instanceof ReadError) || error.status >= 500 || error.status === 429
        setState((previous) => ({
          ...(transient && previous.path === path ? previous : {}),
          path,
          error: failure(error),
        }))
        if (!transient) return
      }
      timer = window.setTimeout(poll, Math.min(30000, period * 2 ** failures))
    }
    const refreshNow = () => {
      void poll()
    }
    refreshNow()
    document.addEventListener('visibilitychange', refreshNow)
    window.addEventListener('online', refreshNow)
    return () => {
      cancel()
      document.removeEventListener('visibilitychange', refreshNow)
      window.removeEventListener('online', refreshNow)
    }
  }, [session, path, period, refresh])
  return state.path === path ? state : { path }
}
export const partial = (data: Page<unknown>) =>
  !!data.pagination.next_cursor || data.items.length !== data.pagination.total
export interface Select {
  openTask: (id: string) => void
  openNode: (id: string) => void
}
