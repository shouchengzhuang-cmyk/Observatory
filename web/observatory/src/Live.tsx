import { LoadHistory, useSamples } from './LiveSamples'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Boxes,
  ChevronRight,
  CircleDot,
  ClipboardList,
  Database,
  FlaskConical,
  LayoutDashboard,
  LockKeyhole,
  Network,
  Power,
  RefreshCw,
  Search,
  Server,
  Terminal,
  X,
} from 'lucide-react'
import {
  apiRoot,
  control,
  demo,
  failure,
  ReadError,
  request,
  terminal,
  useFeed,
  type Connected,
  type Health,
  type Identity,
  type Page,
  type Project,
  type Quota,
  type Session,
  type Service,
  type Task,
  type Worker,
} from './LiveData'
import {
  Coverage,
  Empty,
  Fleet,
  Fresh,
  NodeCard,
  NodeDetail,
  Pages,
  Quotas,
  Restricted,
  ServiceDetail,
  Services,
} from './LivePanels'
import { Tasks, TaskDetail } from './LiveTasks'
import './Live.css'
import { GatewayPanel } from './LiveGateway'
import type { Post } from './LiveData'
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
        <div
          key={
            demo && name === 'postgresql' ? 'SQLite' : demo && name === 'redis' ? 'FakeRedis' : name
          }
        >
          <Database size={14} />
          {demo && name === 'postgresql' ? 'SQLite' : demo && name === 'redis' ? 'FakeRedis' : name}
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
      <h2>{local ? '独立实验 · 无需登录' : demo ? '隔离演示环境' : '同源 · 只读'}</h2>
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

const sections = {
  overview: { label: '集群总览', icon: LayoutDashboard },
  nodes: { label: '节点', icon: Server },
  tasks: { label: '任务', icon: ClipboardList },
  services: { label: '服务与配额', icon: Boxes },
  gateway: { label: 'Gateway', icon: Activity },
}
type Section = keyof typeof sections
type WorkspaceProps = Connected & {
  section: Section
  go: (key: Section) => void
  refreshNow: () => void
  close: (msg?: string) => void
  command: boolean
  toggle: (on: boolean) => void
}
function Workspace({
  session,
  refresh,
  section,
  go,
  refreshNow,
  close,
  command,
  toggle,
}: WorkspaceProps) {
  const identity = useFeed<Identity>(session, 'api/v1/auth/whoami', refresh, 15000)
  const { role, kind } = session.identity
  const admin = role === 'owner' || role === 'admin'
  const listWorkers = admin || kind === 'legacy'
  const nodeFeed = useFeed<Page<Worker>>(session, listWorkers ? 'api/v1/workers' : '', refresh)
  const taskFeed = useFeed<Page<Task>>(
    session,
    'api/v1/tasks',
    refresh,
    session.isolated ? 2000 : 5000,
  )
  const samples = useSamples(taskFeed)
  const serviceFeed = useFeed<Page<Service>>(
    session,
    kind === 'legacy' ? '' : 'api/v1/services',
    refresh,
  )
  const quota = useFeed<Quota>(
    session,
    admin ? 'api/v1/projects/' + encodeURIComponent(session.project.id) + '/quota' : '',
    refresh,
  )
  const access = listWorkers && nodeFeed.error !== '权限受限'
  const nodes = nodeFeed.data?.items ?? [],
    tasks = taskFeed.data?.items ?? [],
    services = serviceFeed.data?.items ?? []
  const [nodeId, setNode] = useState(''),
    [taskId, setTask] = useState(''),
    [serviceId, setService] = useState('')
  const [scope, setScope] = useState('')
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(0)
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const dialog = useRef<HTMLDialogElement>(null)
  const [confirm, setConfirm] = useState('')
  const cancelDialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    document.querySelector('.obs-live')?.scrollTo({ top: 0 })
  }, [section, taskId, nodeId, serviceId])
  useEffect(() => {
    const latest = identity.data
    if (
      latest &&
      (latest.project_id !== session.project.id || latest.role !== role || latest.kind !== kind)
    )
      close('项目或权限已变化，请重新连接')
  }, [identity.data, session, role, kind, close])
  useEffect(() => {
    if (command) {
      setQuery('')
      dialog.current?.showModal()
      dialog.current?.querySelector('input')?.focus()
    } else dialog.current?.close()
  }, [command])
  useEffect(() => {
    if (confirm) cancelDialog.current?.showModal()
    else cancelDialog.current?.close()
  }, [confirm])
  const selectedNode = nodes.find((w) => w.id === nodeId),
    selectedTask = tasks.find((t) => t.id === taskId),
    selectedService = services.find((s) => s.id === serviceId)
  const filtered = nodes.filter((n) =>
    [
      n.id,
      n.hostname,
      n.node_name,
      n.gpu_model,
      n.status,
      ...n.runtime_types,
      ...Object.entries(n.labels).flat(),
    ]
      .join(' ')
      .toLowerCase()
      .includes(filter.toLowerCase()),
  )
  function openTask(id: string) {
    setTask(id)
    if (section !== 'tasks') setScope('')
    go('tasks')
    toggle(false)
  }
  function openNode(id: string) {
    setFilter('')
    setNode(id)
    setPage(0)
    go('nodes')
    toggle(false)
  }
  function openService(id: string) {
    setService(id)
    go('services')
    toggle(false)
  }
  function showTasks(status: string) {
    setScope(status)
    setTask('')
    go('tasks')
  }
  async function act(action: 'batch' | 'single' | 'retry' | 'lease' | 'cancel') {
    if (!session.isolated || busy) return
    setBusy(true)
    setNotice('')
    try {
      if (action === 'cancel') {
        if (!confirm) return
        await session.post('api/v1/tasks/' + encodeURIComponent(confirm) + '/cancel', {})
        setNotice('已发送取消请求 · 最终状态以任务记录为准')
      } else {
        const result = await session.post<{ task_ids: string[] }>('observatory-demo/submit', {
          scenario: action,
        })
        setNotice('已提交 ' + result.task_ids.length + ' 个 Fake 任务')
        if (result.task_ids.length) openTask(result.task_ids[result.task_ids.length - 1])
      }
    } catch (error) {
      setNotice(failure(error) + ' · 请核对任务列表，不会自动重发')
    } finally {
      setBusy(false)
      setConfirm('')
      refreshNow()
    }
  }
  const pageSize = section === 'overview' ? 4 : 8
  const pageCount = Math.ceil(filtered.length / pageSize)
  const current = section === 'overview' ? 0 : Math.min(page, Math.max(pageCount - 1, 0))
  const matrix = (
    <section className="ol-panel">
      <header>
        <h2>
          <Server />
          节点矩阵 · {nodeFeed.data?.pagination.total ?? '—'}
        </h2>
        <Coverage feed={nodeFeed} />
        {section === 'overview' && access && (
          <button className="ol-link" onClick={() => go('nodes')}>
            全部节点
            <ChevronRight />
          </button>
        )}
      </header>
      {!access ? (
        <Restricted />
      ) : (
        <>
          {section === 'nodes' && (
            <div className="ol-filters">
              <label>
                <Search />
                <input
                  type="search"
                  placeholder="节点、标签、卡型或运行时"
                  aria-label="搜索节点"
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value)
                    setPage(0)
                  }}
                />
              </label>
            </div>
          )}
          <div className="ol-node-grid">
            {filtered.slice(current * pageSize, (current + 1) * pageSize).map((node) => (
              <NodeCard
                node={node}
                key={node.id}
                open={() => openNode(node.id)}
                selected={section === 'nodes' && nodeId === node.id}
              />
            ))}
          </div>
          {nodeFeed.data && !filtered.length && (
            <Empty>{nodes.length ? '没有匹配的节点' : '尚无注册节点'}</Empty>
          )}
          {nodes.length > 0 && (
            <div className="ol-legend">
              <span>预留</span>
              <span>未预留</span>
              <small>按数量示意 · 点节点查设备</small>
            </div>
          )}
          {section === 'nodes' && <Pages count={pageCount} page={current} change={setPage} />}
        </>
      )}
    </section>
  )
  const options = !command
    ? []
    : [
        ...Object.entries(sections).map(([id, { label }]) => ({
          text: '转到 ' + label,
          select: () => {
            go(id as Section)
            toggle(false)
          },
        })),
        ...nodes.map((n) => ({ text: '节点 · ' + n.id, select: () => openNode(n.id) })),
        ...services.map((s) => ({ text: '服务 · ' + s.name, select: () => openService(s.id) })),
        ...tasks.map((t) => ({ text: '任务 · ' + t.id, select: () => openTask(t.id) })),
      ]
        .filter((x) => x.text.toLowerCase().includes(query.toLowerCase()))
        .slice(0, 24)
  const issue =
    identity.error || [taskFeed, nodeFeed, serviceFeed, quota].some((f) => f.error && f.stamp)
  const stats = [
    ['未终结任务', tasks.filter((t) => !terminal.has(t.status)).length, 'active'],
    ['运行中', tasks.filter((t) => t.status === 'running').length, 'running'],
    ['已入队', tasks.filter((t) => t.status === 'queued').length, 'queued'],
    ['失败', tasks.filter((t) => t.status === 'failed').length, 'failed'],
  ] as const
  return (
    <>
      <div className="ol-project">
        <strong>{session.project.name}</strong>
        <span className="ol-role">{role ?? kind}</span>
        <span className="ol-source">
          {session.isolated ? '隔离任务 · Fake' : 'Mini API · 只读'}
        </span>
        <small>{session.isolated ? '任务 2 秒' : '列表 5 秒'} · 分项采样 · 本地时间</small>
        {issue && (
          <span role="status" className="ol-warning">
            连接异常，正在重新核对
          </span>
        )}
        {session.isolated && (
          <div className="ol-tools">
            <button className="ol-accent" disabled={busy} onClick={() => act('batch')}>
              提交排队实验
            </button>
            <button disabled={busy} onClick={() => act('retry')}>
              故障重试
            </button>
            <button
              disabled={busy}
              onClick={() => act('lease')}
              title="仅将新建 Fake 任务的首次租约提前到期"
            >
              租约过期
            </button>
            <button disabled={busy} onClick={() => act('single')}>
              单卡任务
            </button>
          </div>
        )}
      </div>
      {(busy || notice) && (
        <div role="status" className="ol-notice">
          {busy ? '正在提交…' : notice}
          {!busy && (
            <button onClick={() => setNotice('')} aria-label="关闭通知">
              <X />
            </button>
          )}
        </div>
      )}
      {section === 'overview' && (
        <>
          {nodeFeed.data && nodes.length > 0 && (
            <>
              <Fleet workers={nodes} />
              <div className="ol-caption">
                全局库存 · CPU 和内存分母为可分配容量 · 含离线节点 · 无 GPU 利用率遥测{' '}
                <Coverage feed={nodeFeed} />
              </div>
            </>
          )}
          <div className="ol-overview">
            <div className="ol-stack">
              {matrix}
              <Tasks feed={taskFeed} openTask={openTask} access={access} compact />
            </div>
            <div className="ol-stack">
              <section className="ol-panel">
                <header>
                  <h2>
                    <Activity />
                    项目负载
                  </h2>
                  <Coverage feed={taskFeed} />
                </header>
                <div className="ol-counts">
                  {stats.map(([label, count, status]) => (
                    <button key={label} onClick={() => showTasks(status)}>
                      <span>{label}</span>
                      <b>{taskFeed.data ? count : '—'}</b>
                    </button>
                  ))}
                </div>
                <LoadHistory samples={samples} />
              </section>
              <Quotas quota={quota} compact />
              <Services feed={serviceFeed} open={openService} compact />
            </div>
          </div>
        </>
      )}
      {section === 'nodes' && (
        <div className="ol-split">
          {matrix}
          {access &&
            (selectedNode ? (
              <div className="ol-stack">
                <NodeDetail
                  key={selectedNode.id}
                  node={selectedNode}
                  tasks={tasks}
                  openTask={openTask}
                  session={session}
                  refresh={refresh}
                />
                <div className="ol-caption">
                  关联任务仅匹配当前已读取项目记录 <Coverage feed={taskFeed} />
                </div>
              </div>
            ) : (
              <Empty>
                {nodeId ? '此节点已不在当前清单中' : '选择节点查看单卡预留、约束和关联任务'}
              </Empty>
            ))}
        </div>
      )}
      {section === 'tasks' && (
        <div className="ol-split">
          <div className="ol-stack">
            <Tasks
              key={scope}
              initial={scope}
              feed={taskFeed}
              openTask={openTask}
              access={access}
              selected={taskId}
            />
            {!access ? (
              <Restricted />
            ) : nodeFeed.data && !nodes.length ? (
              <Empty>尚无注册节点</Empty>
            ) : null}
          </div>
          {selectedTask ? (
            <TaskDetail
              key={taskId}
              session={session}
              refresh={refresh}
              task={selectedTask}
              access={access}
              openNode={openNode}
              cancel={session.isolated && !busy ? setConfirm : undefined}
            />
          ) : (
            <Empty>
              {taskId
                ? '正在核对任务，当前读取范围中暂无此 ID'
                : '选择任务查看调度、执行和恢复记录'}
            </Empty>
          )}
        </div>
      )}
      {section === 'gateway' && (
        <GatewayPanel
          session={session}
          refresh={refresh}
          openService={openService}
          services={services}
        />
      )}
      {section === 'services' && (
        <div className="ol-split">
          <div className="ol-stack">
            <Services feed={serviceFeed} open={openService} />
            <Quotas quota={quota} />
          </div>
          {selectedService ? (
            <ServiceDetail
              key={serviceId}
              service={selectedService}
              access={access}
              session={session}
              refresh={refresh}
              openNode={openNode}
            />
          ) : (
            <Empty>选择服务查看部署代次与副本健康</Empty>
          )}
        </div>
      )}
      <dialog ref={dialog} aria-label="命令面板" onCancel={() => toggle(false)}>
        <div className="ol-tools">
          <Search />
          <input
            aria-label="搜索命令和对象"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="按任务 ID、节点或服务名搜索"
            onKeyDown={(event) => {
              if (event.key === 'Enter') options[0]?.select()
            }}
          />
          <button aria-label="关闭面板" onClick={() => toggle(false)}>
            <X />
          </button>
        </div>
        {command &&
          options.map((o, i) => (
            <button key={i} className="ol-list" onClick={o.select}>
              {o.text}
              <ChevronRight />
            </button>
          ))}
        {command && !options.length && <Empty>当前已读对象中没有匹配项</Empty>}
      </dialog>
      <dialog ref={cancelDialog} aria-label="确认取消" onCancel={() => setConfirm('')}>
        <h2>取消隔离环境中的任务？</h2>
        <p>
          <code>{confirm}</code>
        </p>
        <p>请求会由 Mini 控制面处理，任务可能在确认前结束。</p>
        <div className="ol-tools">
          <button onClick={() => setConfirm('')} disabled={busy}>
            返回
          </button>
          <button className="ol-danger" disabled={busy} onClick={() => act('cancel')}>
            确认取消
          </button>
        </div>
      </dialog>
    </>
  )
}

export default function Live({ onBack }: { onBack: () => void }) {
  const [session, setSession] = useState<Session | null>(null)
  const [refresh, setRefresh] = useState(0),
    [connecting, setConnecting] = useState(false),
    [error, setError] = useState('')
  const [section, setSection] = useState<Section>('overview'),
    [command, setCommand] = useState(false)
  const attempt = useRef<AbortController | null>(null)
  const logout = useRef<(() => void) | null>(null)
  function disconnect(message = '') {
    attempt.current?.abort()
    logout.current?.()
    logout.current = null
    setSession(null)
    setConnecting(false)
    setError(message)
    setSection('overview')
    setCommand(false)
  }
  useEffect(() => {
    const clear = () => disconnect()
    window.addEventListener('pagehide', clear)
    return () => {
      window.removeEventListener('pagehide', clear)
      attempt.current?.abort()
      logout.current?.()
      logout.current = null
    }
  }, [])
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (
        session &&
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'k' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        setCommand(true)
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  }, [session])
  async function connect(supplied?: string) {
    if (!control || !window.isSecureContext || connecting || (!demo && !supplied)) return
    disconnect()
    const controller = new AbortController()
    attempt.current = controller
    const { signal } = controller
    setConnecting(true)
    try {
      const isolated = !supplied && demo
      const key =
        supplied ??
        (await request<{ api_key: string }>('observatory-demo/session', signal, undefined, {}))
          .api_key
      if (signal.aborted) return
      if (!key || typeof key !== 'string') throw new ReadError(401)
      if (isolated)
        logout.current = () => {
          void request('observatory-demo/logout', new AbortController().signal, key, {}).catch(
            () => {},
          )
        }
      const identity = await request<Identity>('api/v1/auth/whoami', signal, key)
      const project = await request<Project>('api/v1/projects/current', signal, key)
      if (signal.aborted) return
      if (!project.id || identity.project_id !== project.id) throw new ReadError(403)
      // A refused endpoint stays blocked until explicit reauthentication.
      const forbidden = new Set<string>()
      async function access<T>(path: string, readSignal: AbortSignal, data?: Post) {
        const endpoint = path.split('?')[0]
        if (forbidden.has(endpoint)) throw new ReadError(403)
        try {
          const response = await request<T>(path, AbortSignal.any([signal, readSignal]), key, data)
          if (
            response &&
            typeof response === 'object' &&
            'project_id' in response &&
            response.project_id !== project.id
          )
            throw new ReadError(403)
          return response
        } catch (e) {
          if (e instanceof ReadError && e.status === 403) forbidden.add(endpoint)
          if (
            !signal.aborted &&
            !readSignal.aborted &&
            e instanceof ReadError &&
            (e.status === 401 || (e.status === 403 && path === 'api/v1/auth/whoami'))
          )
            disconnect(failure(e))
          throw e
        }
      }
      setSession({
        identity,
        project,
        isolated,
        get: access,
        generate: async (prompt, stream, max, cancel) => {
          if (!isolated || !demo) throw new ReadError(403)
          const response = await fetch(new URL('v1/chat/completions', apiRoot), {
            method: 'POST',
            redirect: 'error',
            mode: 'same-origin',
            credentials: 'omit',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': key },
            signal: AbortSignal.any([signal, cancel, AbortSignal.timeout(120000)]),
            body: JSON.stringify({
              model: 'observatory-cpu',
              messages: [{ role: 'user', content: prompt }],
              stream,
              max_tokens: max,
            }),
          })
          if (response.status === 401) disconnect('凭据已失效')
          return response
        },
        post: (path, data) => {
          if (!isolated) return Promise.reject(new ReadError(403))
          return access(path, signal, data)
        },
      })
    } catch (e) {
      if (!signal.aborted) disconnect(failure(e))
    } finally {
      if (!signal.aborted) setConnecting(false)
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const field = e.currentTarget.querySelector('input')!
    const key = field.value.trim()
    field.value = ''
    if (key) void connect(key)
  }
  return (
    <main className="obs-live">
      <div className="ol-bar">
        <strong>
          <img alt="" src="./mark.svg" width="27" />
          Observatory
        </strong>
        {session && (
          <nav>
            {Object.entries(sections).map(([key, { label, icon: Icon }]) => (
              <button
                key={key}
                aria-current={key === section ? 'page' : undefined}
                onClick={() => setSection(key as Section)}
              >
                <Icon />
                {label}
              </button>
            ))}
          </nav>
        )}
        <div className="ol-tools">
          {session && (
            <button title="命令面板 Ctrl+K" aria-label="命令面板" onClick={() => setCommand(true)}>
              <Search />
              <kbd>Ctrl K</kbd>
            </button>
          )}
          {(!control || demo) && (
            <button
              onClick={() => {
                disconnect()
                onBack()
              }}
            >
              <FlaskConical />
              调度实验室
            </button>
          )}
          {control && (
            <>
              <a
                href={new URL('workbench', apiRoot).href}
                target="_blank"
                rel="noopener noreferrer"
              >
                Workbench
                <ArrowUpRight />
              </a>
              <button onClick={() => setRefresh((n) => n + 1)}>
                <RefreshCw />
                刷新
              </button>
              {session && (
                <button onClick={() => disconnect()}>
                  <Power />
                  断开
                </button>
              )}
            </>
          )}
        </div>
      </div>
      <div className="ol-body">
        {control && <HealthStrip refresh={refresh} />}
        {session ? (
          <Workspace
            session={session}
            refresh={refresh}
            section={section}
            go={setSection}
            command={command}
            toggle={setCommand}
            close={disconnect}
            refreshNow={() => setRefresh((n) => n + 1)}
          />
        ) : (
          <div className="ol-intro">
            <section className="ol-login">
              <div className="ol-kicker">
                <CircleDot />
                {control
                  ? demo
                    ? 'CONTROL PLANE / LOCAL'
                    : 'CONTROL PLANE / READ ONLY'
                  : 'LOCAL LAB / SIMULATION'}
              </div>
              <h1>{control ? (demo ? '本机联合演示' : '连接当前项目') : '控制面接入'}</h1>
              {!control ? (
                <>
                  <p>当前处于独立实验模式，不读取在线节点、任务或日志。</p>
                  <button className="ol-accent" onClick={onBack}>
                    <ArrowLeft />
                    返回调度实验
                  </button>
                </>
              ) : !window.isSecureContext ? (
                <p role="alert">请使用 HTTPS 或本机回环地址连接。当前页面不接收密钥。</p>
              ) : demo ? (
                <>
                  <p>
                    连接运行中的 Mini 调度器与 Worker。使用 SQLite、FakeRedis 和替身
                    GPU，支持在隔离项目内提交、取消任务并调查调度过程。
                  </p>
                  <button className="ol-accent" disabled={connecting} onClick={() => connect()}>
                    <Power />
                    {connecting ? '连接中…' : '进入隔离演示'}
                  </button>
                </>
              ) : (
                <>
                  <code>{apiRoot.href}</code>
                  <form onSubmit={submit} autoComplete="off">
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
                    <button className="ol-accent" disabled={connecting}>
                      <LockKeyhole />
                      {connecting ? '验证身份中…' : '只读连接'}
                    </button>
                  </form>
                </>
              )}
              {error && (
                <p className="ol-warning" role="alert">
                  {error}
                </p>
              )}
            </section>
            <Guide local={!control} />
          </div>
        )}
      </div>
    </main>
  )
}
