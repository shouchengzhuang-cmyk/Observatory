import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Database,
  Fingerprint,
  LockKeyhole,
  Network,
  Power,
  RefreshCw,
  Server,
  Terminal,
} from 'lucide-react'
import './Live.css'

type Identity = { project_id: string; role: string | null; kind: string }
type Project = { id: string; name: string }
type Page<T> = { items: T[]; pagination: { total: number; next_cursor: string | null } }
type Health = { status: string; checks: Record<string, string> | null }
type Worker = {
  id: string
  status: string
  gpu_count: number
  reserved_gpus: number
  gpu_model: string | null
  running_tasks: number
  concurrency: number
  runtime_types: string[]
  last_heartbeat_at: string
  overcommitted: boolean
}
type Task = {
  id: string
  status: string
  gpu_count: number
  gpu_model: string | null
  runtime_type: string
  queued_at: string | null
  assigned_at: string | null
  created_at: string
  project_id: string
}
type Decision = {
  task_id: string
  state: string
  reason: string | null
  considered_workers: number
  attempts_total: number
  rejections: Record<string, number>
  latest_attempt_at: string | null
}
type Timeline = {
  task_id: string
  events: { sequence: number; event_type: string; created_at: string; status: string }[]
}
type LogPage = {
  task_id: string
  logs: { sequence: number; stream: string; timestamp: string; content: string }[]
  pagination: { total: number }
}

const apiRoot = new URL('../', window.location.href)
const control = !!document.querySelector('meta[name="observatory-mode"][content="control"]')
// Mini stores UTC timestamps. SQLite can return the same fields without the UTC suffix.
function instant(value: string | number) {
  return new Date(
    typeof value === 'string' && !/(Z|[+-]\d\d:\d\d)$/i.test(value) ? value + 'Z' : value,
  )
}
const time = (value: string | number) =>
  instant(value).toLocaleTimeString('zh-CN', { hour12: false })
const dateTime = (value: string) => instant(value).toLocaleString('zh-CN', { hour12: false })
const runType = (value: string) =>
  value === 'fake' ? 'Fake · 替身' : ['docker', 'kubernetes'].includes(value) ? value : '来源未知'

class ReadError extends Error {
  constructor(readonly status: number) {
    super('HTTP ' + status)
  }
}
const failure = (e: unknown) => {
  if (!(e instanceof ReadError)) return '连接超时或响应异常'
  if (e.status === 401) return '凭据无效或已失效，请重新连接'
  if (e.status === 403) return '访问被拒绝，请确认项目权限'
  if (e.status === 429) return '请求受限，请稍后重试'
  return e.message
}

async function read<T>(path: string, signal: AbortSignal, key?: string): Promise<T> {
  const response = await fetch(new URL(path, apiRoot), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    cache: 'no-store',
    mode: 'same-origin',
    redirect: 'error',
    credentials: 'omit',
    headers: key ? { 'X-API-Key': key } : {},
  })
  const healthReport = (path === 'health' || path === 'readyz') && response.status === 503
  if (!response.ok && !healthReport) throw new ReadError(response.status)
  const body = await response.json()
  if (!body || typeof body !== 'object' || (healthReport && body.status !== 'degraded')) {
    throw new Error('Invalid response')
  }
  if (path.startsWith('api/v1/tasks?') || path.startsWith('api/v1/workers?')) {
    if (!Array.isArray(body.items) || !Number.isInteger(body.pagination?.total))
      throw new Error('Invalid list')
  }
  if (path.endsWith('/timeline') && !Array.isArray(body.events)) throw new Error('Invalid timeline')
  if (path.endsWith('/scheduling') && !body.rejections) throw new Error('Invalid scheduling')
  if (path.includes('/logs?') && (!Array.isArray(body.logs) || !body.pagination))
    throw new Error('Invalid logs')
  return body
}

type Session = {
  identity: Identity
  project: Project
  get: <T>(path: string, signal: AbortSignal) => Promise<T>
}
type Feed<T> = { path: string; data?: T; stamp?: number; error?: string }

// One outstanding request per view. Cursors, task selection and session changes retire the old read.
function useFeed<T>(
  session: Session | null,
  path: string,
  refresh: number,
  period = 5000,
): Feed<T> {
  const [state, setState] = useState<Feed<T>>({ path: '' })
  useEffect(() => {
    let current: AbortController | undefined
    let timer: number | undefined
    let failures = 0
    const cancel = () => {
      window.clearTimeout(timer)
      current?.abort()
    }
    const poll = async () => {
      cancel()
      if (document.hidden) return
      current = new AbortController()
      const { signal } = current
      try {
        const data = session ? await session.get<T>(path, signal) : await read<T>(path, signal)
        if (signal.aborted) return
        failures = 0
        setState({ data, path, stamp: Date.now() })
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
    const visibility = () => {
      void poll()
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      cancel()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [session, path, period, refresh])
  return state.path === path ? state : { path }
}

function Fresh({ feed }: { feed: Feed<unknown> }) {
  if (feed.error)
    return (
      <span className="ol-warning" role="status">
        {feed.error}
        {feed.stamp && ' · 已过期 ' + time(feed.stamp)}
      </span>
    )
  return <span className="ol-muted">{feed.stamp ? time(feed.stamp) : '读取中…'}</span>
}

function HealthStrip({ refresh }: { refresh: number }) {
  const live = useFeed<Health>(null, 'livez', refresh)
  const ready = useFeed<Health>(null, 'readyz', refresh)
  const health = useFeed<Health>(null, 'health', refresh)
  return (
    <div className="ol-health">
      {(
        [
          ['存活', live],
          ['就绪', ready],
          ['整体', health],
        ] as const
      ).map(([name, feed]) => (
        <div key={name}>
          <Activity size={16} />
          {name}
          <strong data-tone={!feed.error && feed.data?.status === 'ok' ? 'good' : 'warn'}>
            {feed.data?.status ?? '—'}
          </strong>
          <Fresh feed={feed} />
        </div>
      ))}
      {Object.entries(health.data?.checks ?? {}).map(([name, value]) => (
        <div key={name}>
          <Database size={14} />
          {name}
          <strong data-tone={!health.error && value === 'ok' ? 'good' : 'warn'}>{value}</strong>
        </div>
      ))}
    </div>
  )
}

function Guide({ local }: { local: boolean }) {
  return (
    <aside className="ol-guide">
      <div className="ol-kicker">
        <Network size={16} /> 接入边界
      </div>
      <h2>{local ? '让控制面保留自己的身份' : '同源 · 只读'}</h2>
      <p>
        {local
          ? '实验服务只运行 Python 仿真。读取在线项目时，请在已启用 Observatory 的 Mini 服务地址下打开 /observatory/。'
          : '仅从当前 Mini API 获取数据。项目任务与全局库存分开授权；设备预留不代表实际利用率。'}
      </p>
      {local && (
        <p>
          源码部署需预先构建前端，并在专用 Mini 实例启动前设置{' '}
          <code>MINI_OBSERVATORY_ENABLED=1</code>。本页不会扫描本机端口或接收项目密钥。
        </p>
      )}
      <h3>
        <Server size={16} /> Workbench
      </h3>
      <p>
        同一部署的 <code>/workbench</code> 保留原有任务和服务操作。两个页面独立认证。
      </p>
      <h3>
        <Terminal size={16} /> GPU-Showcase
      </h3>
      <p>
        原演示通过替身运行时展示单卡排队。仅当该演示已在本机启动时，才可另行查看。此链接不会附带凭据。
      </p>
      <a href="http://127.0.0.1:48107/show" target="_blank" rel="noopener noreferrer">
        本机演示页 <ArrowUpRight size={14} />
      </a>
    </aside>
  )
}

function Pager({
  next,
  stack,
  change,
}: {
  next?: string | null
  stack: string[]
  change: (c: string[]) => void
}) {
  return (
    <div className="ol-pages">
      <button
        onClick={() => change(stack.slice(0, -1))}
        disabled={!stack.length}
        aria-label="上一页"
      >
        <ChevronLeft size={15} />
      </button>
      <span>{stack.length + 1}</span>
      <button onClick={() => next && change([...stack, next])} disabled={!next} aria-label="下一页">
        <ChevronRight size={15} />
      </button>
    </div>
  )
}

type Connected = { session: Session; refresh: number }

function Inventory({ session, refresh }: Connected) {
  const [stack, setStack] = useState<string[]>([])
  const cursor = stack.at(-1)
  const feed = useFeed<Page<Worker>>(
    session,
    'api/v1/workers?limit=8' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
    refresh,
  )
  return (
    <section className="ol-panel">
      <header>
        <h2>全局库存 · {feed.data?.pagination.total ?? '—'} 台</h2>
        <Fresh feed={feed} />
      </header>
      <p>GPU 预留 / 库存 · 无物理利用率数据</p>
      {feed.data?.items.map((node) => (
        <article key={node.id} className="ol-worker">
          <div>
            <strong>{node.id}</strong>
            <span data-tone={node.status === 'online' && !node.overcommitted ? 'good' : 'warn'}>
              {node.overcommitted ? '超配' : node.status}
            </span>
          </div>
          <div>
            <span>{node.gpu_model ?? '未报告卡型'}</span>
            <b>
              {node.reserved_gpus} / {node.gpu_count} GPU
            </b>
          </div>
          <progress
            value={node.reserved_gpus}
            max={Math.max(1, node.gpu_count)}
            aria-label="GPU 预留"
          />
          <small>
            执行槽 {node.running_tasks} / {node.concurrency} · 支持{' '}
            {node.runtime_types.join(', ') || '未知'}
          </small>
          <small>心跳 {dateTime(node.last_heartbeat_at)}</small>
        </article>
      ))}
      {feed.data?.items.length === 0 && <p>尚无注册节点</p>}
      <Pager stack={stack} change={setStack} next={feed.data?.pagination.next_cursor} />
    </section>
  )
}

function Logs({ session, refresh, path, task }: Connected & { path: string; task: string }) {
  const [stack, setStack] = useState<string[]>([])
  const feed = useFeed<LogPage>(
    session,
    path + '/logs?limit=50&offset=' + (stack.at(-1) ?? '0'),
    refresh,
  )
  const data = feed.data?.task_id === task ? feed.data : undefined
  const lines = data?.logs ?? []
  const more = !!data && data.pagination.total > stack.length * 50 + lines.length
  return (
    <div>
      <header>
        <h3>任务日志 · {data?.pagination.total ?? '—'} 条</h3>
        <Fresh feed={feed} />
      </header>
      <pre>
        {lines.map((item) => (
          <span key={item.sequence}>
            {time(item.timestamp)} {item.stream} · {item.content}
            {'\n'}
          </span>
        ))}
        {data && lines.length === 0 && '暂无日志'}
      </pre>
      <Pager
        stack={stack}
        change={setStack}
        next={more ? lines.at(-1)?.sequence.toString() : null}
      />
    </div>
  )
}

function Details({ task, session, refresh }: Connected & { task: Task }) {
  const [showLogs, setShowLogs] = useState(false)
  const path = 'api/v1/tasks/' + encodeURIComponent(task.id)
  const scheduling = useFeed<Decision>(session, path + '/scheduling', refresh, 2500)
  const timeline = useFeed<Timeline>(session, path + '/timeline', refresh, 2500)
  const decision = scheduling.data?.task_id === task.id ? scheduling.data : undefined
  const events = timeline.data?.task_id === task.id ? timeline.data.events : undefined
  return (
    <section className="ol-panel ol-detail">
      <header>
        <h2>调度诊断</h2>
        <strong className="ol-source">{runType(task.runtime_type)}</strong>
      </header>
      <code>{task.id}</code>
      <p>
        {task.status} · {task.gpu_count} GPU · {task.gpu_model ?? '未指定卡型'}
      </p>
      <p>
        入队 {task.queued_at ? dateTime(task.queued_at) : '—'}　分配{' '}
        {task.assigned_at ? dateTime(task.assigned_at) : '—'}
      </p>
      <header>
        <h3>调度尝试 · {decision?.attempts_total ?? '—'}</h3>
        <Fresh feed={scheduling} />
      </header>
      {decision && (
        <>
          <p>
            {decision.state} · 考虑过 {decision.considered_workers} 个节点{' '}
            {decision.reason && ' · ' + decision.reason}
          </p>
          {Object.entries(decision.rejections).map(([reason, count]) => (
            <div className="ol-reject" key={reason}>
              <code>{reason}</code>
              <b>× {count}</b>
            </div>
          ))}
          {!Object.keys(decision.rejections).length && <p>无已记录的拒绝原因</p>}
          <small>按尝试聚合，可能多次统计同一节点。未提供逐机评分。</small>
        </>
      )}
      <header>
        <h3>生命周期</h3>
        <Fresh feed={timeline} />
      </header>
      <ol>
        {events?.map((item) => (
          <li key={item.sequence}>
            <time title={dateTime(item.created_at)}>{time(item.created_at)}</time>
            <span>{item.event_type}</span>
            <b>{item.status}</b>
          </li>
        ))}
      </ol>
      {events?.length === 0 && <p>暂无生命周期事件</p>}
      <button onClick={() => setShowLogs(!showLogs)} aria-expanded={showLogs}>
        <Terminal size={15} />
        {showLogs ? '收起并清除日志' : '按需读取日志'}
      </button>
      {showLogs && <Logs session={session} refresh={refresh} path={path} task={task.id} />}
    </section>
  )
}

function Workspace({ session, refresh }: Connected) {
  const [status, setStatus] = useState('')
  const [stack, setStack] = useState<string[]>([])
  const [selected, setSelected] = useState('')
  const cursor = stack.at(-1)
  const query = new URLSearchParams({ limit: '16' })
  if (cursor) query.set('cursor', cursor)
  if (status) query.set('status', status)
  const tasks = useFeed<Page<Task>>(session, 'api/v1/tasks?' + query.toString(), refresh)
  const queue = useFeed<Page<Task>>(session, 'api/v1/tasks?limit=1&status=queued', refresh)
  const items = tasks.data?.items.filter((item) => item.project_id === session.project.id) ?? []
  const task = items.find((item) => item.id === selected)
  const canReadWorkers =
    session.identity.role === 'owner' ||
    session.identity.role === 'admin' ||
    session.identity.kind === 'legacy'
  return (
    <>
      <div className="ol-project">
        <div>
          <Fingerprint size={16} />
          {session.project.name} · {session.identity.role ?? session.identity.kind}
        </div>
        <div>
          已入队 <strong>{queue.data?.pagination.total ?? '—'}</strong>
          <Fresh feed={queue} />
        </div>
        <small>本地时间 · 列表 5 秒 · 诊断 2.5 秒 · 分项采样</small>
      </div>
      <div className="ol-columns">
        <section className="ol-panel">
          <header>
            <h2>项目任务 · {tasks.data?.pagination.total ?? '—'}</h2>
            <Fresh feed={tasks} />
          </header>
          <select
            aria-label="任务状态"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value)
              setStack([])
              setSelected('')
            }}
          >
            <option value="">全部状态</option>
            {[
              'queued',
              'pending',
              'scheduling',
              'assigned',
              'running',
              'failed',
              'succeeded',
              'cancelled',
              'retrying',
              'timed_out',
            ].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          {items.map((item) => (
            <button
              key={item.id}
              className="ol-task"
              aria-pressed={selected === item.id}
              title={item.id}
              onClick={() => setSelected(item.id)}
            >
              <span>
                <code>{item.id.slice(0, 8)}</code>
                <small>
                  {runType(item.runtime_type)} · {item.gpu_count} GPU
                </small>
              </span>
              <span>
                <b>{item.status}</b>
                <small title={dateTime(item.created_at)}>{time(item.created_at)}</small>
              </span>
            </button>
          ))}
          {tasks.data && items.length === 0 && <p>当前范围内没有任务</p>}
          <Pager
            stack={stack}
            change={(page) => {
              setStack(page)
              setSelected('')
            }}
            next={tasks.data?.pagination.next_cursor}
          />
        </section>
        {task ? (
          <Details key={task.id} session={session} refresh={refresh} task={task} />
        ) : (
          <section className="ol-panel ol-empty">
            <CircleDot size={24} />
            <h2>选择一个项目任务</h2>
            <p>
              查看调度拒因、状态变更与执行日志。执行类型以任务记录为准，无法推断物理设备实测结果。
            </p>
          </section>
        )}
        {canReadWorkers ? (
          <Inventory session={session} refresh={refresh} />
        ) : (
          <section className="ol-panel ol-empty">
            <LockKeyhole size={22} />
            <h2>全局库存受限</h2>
            <p>当前角色没有 WORKER_READ 权限，未请求节点数据。</p>
          </section>
        )}
      </div>
    </>
  )
}

export default function Live({ onBack }: { onBack: () => void }) {
  const [session, setSession] = useState<Session | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef<AbortController | null>(null)
  const secure = window.isSecureContext
  function disconnect(message = '') {
    attempt.current?.abort()
    setSession(null)
    setConnecting(false)
    setError(message)
  }
  useEffect(() => {
    const clear = () => disconnect()
    window.addEventListener('pagehide', clear)
    return () => {
      window.removeEventListener('pagehide', clear)
      attempt.current?.abort()
    }
  }, [])

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!control || !secure || connecting) return
    const field = event.currentTarget.querySelector('input')!
    const key = field.value.trim()
    field.value = ''
    if (!key) return
    disconnect()
    const controller = new AbortController()
    attempt.current = controller
    const { signal } = controller
    setConnecting(true)
    try {
      const identity = await read<Identity>('api/v1/auth/whoami', signal, key)
      const project = await read<Project>('api/v1/projects/current', signal, key)
      if (signal.aborted) return
      if (!project.id || identity.project_id !== project.id) throw new ReadError(403)
      setSession({
        identity,
        project,
        async get<T>(path: string, readSignal: AbortSignal) {
          try {
            return await read<T>(path, AbortSignal.any([signal, readSignal]), key)
          } catch (error) {
            if (
              !signal.aborted &&
              !readSignal.aborted &&
              error instanceof ReadError &&
              [401, 403].includes(error.status)
            ) {
              disconnect(failure(error))
            }
            throw error
          }
        },
      })
    } catch (error) {
      if (!signal.aborted) disconnect(failure(error))
    } finally {
      if (!signal.aborted) setConnecting(false)
    }
  }

  return (
    <main className="obs-live">
      <div className="ol-bar">
        {!control && (
          <button onClick={onBack}>
            <ArrowLeft size={16} /> 返回实验室
          </button>
        )}
        <strong>
          Observatory <span>/ 控制面</span>
        </strong>
        {control && (
          <>
            <a href={new URL('workbench', apiRoot).href} target="_blank" rel="noopener noreferrer">
              Workbench <ArrowUpRight size={14} />
            </a>
            <button onClick={() => setRefresh((n) => n + 1)}>
              <RefreshCw size={15} /> 刷新
            </button>
            {session && (
              <button onClick={() => disconnect()}>
                <Power size={15} /> 断开
              </button>
            )}
          </>
        )}
      </div>
      <div className="ol-body">
        {control && <HealthStrip refresh={refresh} />}
        {session ? (
          <Workspace session={session} refresh={refresh} />
        ) : (
          <div className="ol-intro">
            <section className="ol-login">
              <div className="ol-kicker">
                <CircleDot size={15} />
                {control ? 'CONTROL PLANE / READ ONLY' : 'LOCAL LAB / SIMULATION'}
              </div>
              <h1>{control ? '连接当前项目' : '控制面接入'}</h1>
              {!control ? (
                <>
                  <p>当前处于独立实验模式，不读取在线节点、任务或日志。</p>
                  <button className="ol-accent" onClick={onBack}>
                    <ArrowLeft size={16} /> 返回调度实验
                  </button>
                </>
              ) : (
                <>
                  <code>{apiRoot.href}</code>
                  {!secure ? (
                    <p role="alert">请使用 HTTPS 或本机回环地址连接。当前页面不接收密钥。</p>
                  ) : (
                    <form onSubmit={connect} autoComplete="off">
                      <label>
                        项目 API Key
                        <input
                          type="password"
                          autoComplete="off"
                          required
                          disabled={connecting}
                          aria-label="项目 API Key"
                        />
                      </label>
                      <small>密钥仅存于此页面内存。断开或刷新后需重新输入。</small>
                      {error && (
                        <p className="ol-warning" role="alert">
                          {error}
                        </p>
                      )}
                      <button className="ol-accent" disabled={connecting}>
                        <LockKeyhole size={15} />
                        {connecting ? '验证身份中…' : '只读连接'}
                      </button>
                    </form>
                  )}
                </>
              )}
            </section>
            <Guide local={!control} />
          </div>
        )}
      </div>
    </main>
  )
}
