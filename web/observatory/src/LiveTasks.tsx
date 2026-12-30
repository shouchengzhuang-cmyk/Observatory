import { Recovery } from './LiveRecovery'
import Teach from './learn/Teach'
import { useState } from 'react'
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  GitBranch,
  History,
  Search,
  Terminal,
  Timer,
} from 'lucide-react'
import {
  dateTime,
  demo,
  runType,
  statusText,
  terminal,
  time,
  useFeed,
  type Connected,
  type Feed,
  type Page,
  type Select,
  type Task,
} from './LiveData'
import { Badge, Coverage, Empty, Fresh, Pages } from './LivePanels'
type Decision = {
  task_id: string
  state: string
  reason: string | null
  considered_workers: number
  attempts_total: number
  rejections: Record<string, number>
  latest_attempt_at: string | null
}
export type Timeline = {
  task_id: string
  events: {
    sequence: number
    event_type: string
    created_at: string
    status: string
    execution_id: string | null
    from_status: string | null
  }[]
}
type LogPage = {
  task_id: string
  logs: { sequence: number; stream: string; timestamp: string; content: string }[]
  pagination: { total: number }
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

type Snapshot = {
  policy_version: string
  captured_at: string
  worker_count: number
  truncated: boolean
  candidates: Array<{
    worker_id: string
    reason: string | null
    rank: number | null
    score: number[] | null
    cpu_available_millicores: number
    memory_available_mb: number
    gpu_available: number
    running_tasks: number
    concurrency: number
  }>
  request: {
    cpu_millicores: number
    memory_mb: number
    gpu_count: number
    gpu_memory_mb: number
    gpu_model: string | null
    runtime_type: string
  }
}
export type Records = {
  storage?: 'process' | 'disabled' | 'host' | 'redis'
  task_id: string
  truncated: boolean
  items: Array<{
    id: string
    created_at: string
    policy: string
    outcome: string
    worker_id: string | null
    reason: string | null
    timestamp_source?: 'assumed_host_local' | 'database_offset'
    effective_priority: number
    snapshot: Snapshot | null
  }>
  reservations: Array<{
    worker_id: string
    execution_id: string
    created_at: string
    released_at: string | null
    release_reason: string | null
    cpu_millicores: number
    memory_mb: number
    gpu_count: number
    allocation_authority: string
    requested_vendor?: string | null
    plugin_observed_at?: string | null
    plugin_device_count?: number | null
  }>
}
const outcomes: Record<string, string> = {
  placed: '已放置',
  rejected: '已拒绝',
  conflict: '预留冲突',
  preemption_requested: '已发起抢占',
}
const reasons: Record<string, string> = {
  insufficient_gpu: '可用 GPU 不足',
  insufficient_gpu_memory: '单卡显存不足',
  gpu_model_mismatch: '卡型不符',
  insufficient_cpu: 'CPU 不足',
  insufficient_memory: '内存不足',
  worker_at_capacity: '执行槽已满',
  worker_not_online: '节点不在线',
  worker_overcommitted: '节点超配',
  label_mismatch: '标签不匹配',
  taint_not_tolerated: '存在未容忍的污点',
  runtime_mismatch: '运行时不匹配',
}
const explanation = (reason: string) => reasons[reason.toLowerCase()] ?? reason
function Inspector({ session, refresh, id }: { id: string } & Connected) {
  const feed = useFeed<Records>(
    session,
    'api/v1/observatory/tasks/' + encodeURIComponent(id) + '/decisions',
    refresh,
    2500,
  )
  const [selected, setSelected] = useState('')
  const records = feed.data?.task_id === id ? feed.data : undefined
  const choices = records?.items ?? []
  const item = selected ? choices.find((a) => a.id === selected) : choices[0]
  const snap = item?.snapshot
  const candidates = snap?.candidates
    .slice()
    .sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity))
  const q = snap?.request
  return (
    <div className="ol-inspector">
      <header>
        <h3>
          <GitBranch />
          历史调度证据
          {records?.storage && (
            <small>
              {
                {
                  redis: 'Redis · 网络共享',
                  host: '同机共享',
                  process: '进程内',
                  disabled: '未启用快照',
                }[records.storage]
              }
            </small>
          )}
        </h3>
        <Fresh feed={feed} />
      </header>
      {records?.truncated && <p className="ol-warning">仅显示接口保留的部分记录</p>}
      {choices.length > 0 ? (
        <select
          aria-label="选择调度尝试"
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
        >
          <option value="">跟随最新一次记录</option>
          {choices.map((attempt) => (
            <option key={attempt.id} value={attempt.id}>
              {dateTime(attempt.created_at)}　{attempt.policy} ·{' '}
              {outcomes[attempt.outcome] ?? attempt.outcome} · {attempt.id.slice(0, 7)}
            </option>
          ))}
        </select>
      ) : (
        records && <Empty>未记录该任务的决策尝试</Empty>
      )}
      {selected && !item && <p>该条记录不在当前返回范围内，请重新选择。</p>}
      {item && (
        <>
          <p>
            <b>{outcomes[item.outcome] ?? item.outcome}</b>　{dateTime(item.created_at)} ·{' '}
            {item.policy} · 有效优先级 {item.effective_priority}
            {item.timestamp_source === 'assumed_host_local' && ' · 按调度机本地时区解释'}
          </p>
          <p>
            {item.worker_id && '记录节点 ' + item.worker_id}{' '}
            {item.reason && explanation(item.reason)}
          </p>
          {records && !feed.error && (
            <Teach
              key={item.id}
              label="解读选机"
              source={{ mode: 'decision', item, partial: records.truncated }}
            />
          )}
          {!snap || !q ? (
            <p className="ol-warning">没有决策时刻的候选快照。无法复原排名或当时的节点容量。</p>
          ) : (
            <>
              <p>
                <code>{snap.policy_version}</code> · 采集于 {dateTime(snap.captured_at)}
              </p>
              <p>
                请求 {q.gpu_count}×{q.gpu_model ?? 'GPU'} · 每卡 {q.gpu_memory_mb} MiB ·{' '}
                {q.cpu_millicores}m CPU · {q.memory_mb} MiB · {runType(q.runtime_type)}
              </p>
              <div className="ol-funnel">
                <span>
                  候选 <b>{snap.worker_count}</b>
                </span>
                <span>
                  快照内通过 <b>{candidates?.filter((c) => c.rank !== null).length}</b>
                </span>
                <span>
                  {item.outcome === 'placed'
                    ? '放置至 ' + (item.worker_id ?? '未记录')
                    : (outcomes[item.outcome] ?? item.outcome)}
                </span>
              </div>
              {snap.truncated && (
                <p className="ol-warning">候选快照已截断，未返回的节点不参与界面计数。</p>
              )}
              <div className="ol-table">
                <table>
                  <thead>
                    <tr>
                      <th>候选节点</th>
                      <th>可用 GPU</th>
                      <th>CPU · m</th>
                      <th>内存 MiB</th>
                      <th>占槽</th>
                      <th>排名</th>
                      <th>首个拒因 / 评分元组</th>
                    </tr>
                  </thead>
                  <tbody>
                    {candidates?.map((c) => (
                      <tr
                        key={c.worker_id}
                        data-won={item.outcome === 'placed' && c.worker_id === item.worker_id}
                      >
                        <td>{c.worker_id}</td>
                        <td>{c.gpu_available}</td>
                        <td>{c.cpu_available_millicores}</td>
                        <td>{c.memory_available_mb}</td>
                        <td>
                          {c.running_tasks}/{c.concurrency}
                        </td>
                        <td>{c.rank ?? '—'}</td>
                        <td title={c.reason ?? JSON.stringify(c.score)}>
                          {c.reason
                            ? explanation(c.reason)
                            : (c.score?.map((n) => Number(n.toFixed(4))).join(' / ') ?? '未记录')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {snap.policy_version === 'mini.choose_placement/v1' && (
                <small>
                  {item.policy.toLowerCase() === 'binpack'
                    ? '依次比较稀缺卡惩罚、负主导占比、负 CPU 占比和负内存占比。'
                    : item.policy.toLowerCase() === 'spread'
                      ? '依次比较主导占比、稀缺卡惩罚和已有任务数。'
                      : ''}
                  元组按升序排列，同分依次按节点 ID、设备 ID 元组升序。纯 CPU
                  任务选择带卡节点时惩罚为 1。展示值截取四位小数，排名来自后端。
                </small>
              )}
            </>
          )}
        </>
      )}
      <h3>预留与释放 · {records?.reservations.length ?? '—'}</h3>
      {records?.reservations.map((r, index) => (
        <article className="ol-reservation" key={r.execution_id + index}>
          <strong>
            {r.worker_id} · 执行 {r.execution_id.slice(0, 8)}
          </strong>
          <p>
            {r.gpu_count} {r.requested_vendor === 'huawei-ascend' ? 'NPU' : 'GPU'} ·{' '}
            {r.cpu_millicores}m CPU · {r.memory_mb} MiB · {r.allocation_authority}
          </p>
          {r.gpu_count > 0 && (
            <p>
              {r.allocation_authority === 'kubernetes_device_plugin'
                ? r.plugin_observed_at &&
                  Number.isFinite(Date.parse(r.plugin_observed_at)) &&
                  r.plugin_device_count === r.gpu_count
                  ? '插件上报 ' + r.plugin_device_count + ' 张 · ' + dateTime(r.plugin_observed_at)
                  : '无完整插件分配证据'
                : '逻辑预留 · 不证明容器实际绑定'}
            </p>
          )}
          <small>
            {dateTime(r.created_at)} 预留 →{' '}
            {r.released_at
              ? dateTime(r.released_at) + ' 释放 · ' + (r.release_reason ?? '原因未记录')
              : '尚无释放记录'}
          </small>
        </article>
      ))}
    </div>
  )
}

// Legacy Mini's SQLite scheduler writes host-local wall time, unlike UTC task fields.
function lastAttempt(value: string | null) {
  if (!value) return '—'
  if (/(Z|[+-]\d\d:\d\d)$/i.test(value)) return dateTime(value)
  if (!demo) return value.replace('T', ' ') + '（时区未记录）'
  return new Date(value).toLocaleString('zh-CN', { hour12: false }) + '（调度机本地）'
}

export function TaskDetail({
  session,
  refresh,
  task,
  openNode,
  access,
  cancel,
}: { task: Task; access: boolean; cancel?: (id: string) => void } & Connected &
  Pick<Select, 'openNode'>) {
  const [showLogs, setShowLogs] = useState(false)
  const [inspect, setInspect] = useState(false)
  const [recover, setRecover] = useState(false)
  const path = 'api/v1/tasks/' + encodeURIComponent(task.id)
  const scheduling = useFeed<Decision>(session, path + '/scheduling', refresh, 2500)
  const timeline = useFeed<Timeline>(session, path + '/timeline', refresh, 2500)
  const decision = scheduling.data?.task_id === task.id ? scheduling.data : undefined
  const events =
    timeline.data?.task_id === task.id
      ? Array.from(new Map(timeline.data.events.map((e) => [e.sequence, e])).values()).sort(
          (a, b) => a.sequence - b.sequence,
        )
      : undefined
  return (
    <section className="ol-panel ol-detail">
      <header>
        <h2>
          <ClipboardList />
          任务诊断
        </h2>
        <Badge value={task.status} />
        <b className="ol-source">{runType(task.runtime_type)}</b>
      </header>
      <code className="ol-id">{task.id}</code>
      <div className="ol-path" aria-label="任务时间戳">
        {(
          [
            ['提交', task.created_at],
            ['入队', task.queued_at],
            ['分配', task.assigned_at],
            ['启动', task.started_at],
            ['终态', task.finished_at],
          ] as const
        ).map(([name, stamp]) => (
          <span key={name} data-known={!!stamp} title={stamp ? dateTime(stamp) : '无时间戳'}>
            <b>{name}</b>
            <time>{stamp ? time(stamp) : '—'}</time>
          </span>
        ))}
      </div>
      <div className="ol-facts">
        <div>
          <small>请求 GPU</small>
          <b>
            {task.gpu_count} × {task.gpu_model ?? '任意卡型'}
          </b>
        </div>
        <div>
          <small>CPU / 内存</small>
          <b>
            {task.cpu_millicores}m / {task.memory_limit_mb} MiB
          </b>
        </div>
        <div>
          <small>优先级</small>
          <b>{task.priority}</b>
        </div>
        <div>
          <small>卡显存要求</small>
          <b>{task.gpu_memory_mb} MiB</b>
        </div>
      </div>

      {task.execution_id && (
        <p>
          执行 <code>{task.execution_id}</code>
          {task.lease_expires_at && ' · 租约到期 ' + dateTime(task.lease_expires_at)}
        </p>
      )}
      {access && task.worker_id && (
        <button className="ol-link" onClick={() => openNode(task.worker_id!)}>
          关联节点 {task.worker_id}
          <ArrowUpRight />
        </button>
      )}
      {access && task.gpu_device_ids?.length > 0 && (
        <details>
          <summary>
            已记录 {task.gpu_device_ids.length} 个设备 ID{' '}
            {task.allocation_authority && ' · ' + task.allocation_authority}
          </summary>
          {task.gpu_device_ids.map((device) => (
            <code key={device}>{device}</code>
          ))}
        </details>
      )}
      {(task.error_message ||
        task.error_code ||
        task.failure_category ||
        task.unschedulable_reason) && (
        <p className="ol-warning">
          {[task.error_code, task.failure_category, task.error_message, task.unschedulable_reason]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      <header>
        <h3>
          <Timer />
          调度尝试 · {decision?.attempts_total ?? '—'}
        </h3>
        <Fresh feed={scheduling} />
      </header>
      {decision && (
        <>
          <p>
            {statusText(decision.state)} · 尝试记录关联 {decision.considered_workers} 个不同节点 ·{' '}
            {lastAttempt(decision.latest_attempt_at)}{' '}
            {decision.reason && ' · ' + explanation(decision.reason)}
          </p>
          {Object.entries(decision.rejections).map(([reason, count]) => (
            <div className="ol-reject" key={reason}>
              <span title={reason}>
                {explanation(reason)}
                <small> {reason !== explanation(reason) && reason}</small>
              </span>
              <progress
                value={count}
                max={Math.max(1, decision.attempts_total)}
                aria-label={reason}
              />
              <b>× {count}</b>
            </div>
          ))}
          {!Object.keys(decision.rejections).length && <p>无已记录的拒绝原因</p>}
          <small>按尝试累计，同一节点可能被多次统计。</small>
        </>
      )}
      <div className="ol-tools">
        {access && (
          <button
            className={inspect ? 'ol-current' : ''}
            onClick={() => setInspect(!inspect)}
            aria-expanded={inspect}
          >
            <GitBranch />
            {inspect ? '收起决策证据' : '决策证据'}
          </button>
        )}
        {access && (
          <button aria-expanded={recover} onClick={() => setRecover(!recover)}>
            <History />
            {recover ? '收起恢复链' : '恢复链'}
          </button>
        )}
        <button onClick={() => setShowLogs(!showLogs)} aria-expanded={showLogs}>
          <Terminal />
          {showLogs ? '收起并清除日志' : '按需读取日志'}
        </button>
        {cancel && !terminal.has(task.status) && (
          <button className="ol-danger" onClick={() => cancel(task.id)}>
            取消此任务
          </button>
        )}
      </div>
      {access && recover && (
        <Recovery
          listStatus={task.status}
          key={task.id}
          id={task.id}
          refresh={refresh}
          session={session}
        />
      )}
      {showLogs && <Logs session={session} refresh={refresh} path={path} task={task.id} />}
      {access && inspect && <Inspector session={session} refresh={refresh} id={task.id} />}
      <header>
        <h3>
          <History />
          生命周期
        </h3>
        <Fresh feed={timeline} />
      </header>
      <p>
        重试 {task.retry_count}/{task.max_retries}　恢复 {task.recovery_count}　抢占{' '}
        {task.preemption_count}
        {task.next_attempt_at && ' · 下次尝试 ' + dateTime(task.next_attempt_at)}
        {task.exit_code != null && ' · 退出码 ' + task.exit_code}
      </p>
      <ol>
        {events?.map((item) => (
          <li key={item.sequence}>
            <time title={dateTime(item.created_at)}>{time(item.created_at)}</time>
            {timeline.error ? (
              <span>{item.event_type}</span>
            ) : (
              <Teach
                className="ol-link"
                title="讲解此生命周期事件"
                label={item.event_type}
                source={{ mode: 'task', events, seq: item.sequence, runtime: runType(task.runtime_type) }}
              />
            )}
            <code title={item.execution_id ?? ''}>{item.execution_id?.slice(0, 8)}</code>
            <span>
              {item.from_status && statusText(item.from_status) + ' → '}
              <b>{statusText(item.status)}</b>
            </span>
          </li>
        ))}
      </ol>
      {events?.length === 0 && <Empty>暂无生命周期事件</Empty>}
    </section>
  )
}

export function Tasks({
  feed,
  openTask,
  access,
  compact = false,
  selected,
  initial = '',
}: {
  feed: Feed<Page<Task>>
  compact?: boolean
  access: boolean
  selected?: string
  initial?: string
} & Pick<Select, 'openTask'>) {
  const [query, setQuery] = useState('')
  const [state, setState] = useState(initial)
  const [runtime, setRuntime] = useState('')
  const [page, setPage] = useState(0)
  const items = feed.data?.items ?? []
  const filtered = items.filter((t) => {
    if (runtime && t.runtime_type !== runtime) return false
    if (state === 'active' ? terminal.has(t.status) : state && t.status !== state) return false
    return [
      t.id,
      t.execution_id,
      t.status,
      statusText(t.status),
      t.image,
      t.gpu_model,
      t.gpu_count + ' GPU',
      access ? t.worker_id : null,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  })
  const rows = compact ? 5 : 14,
    count = Math.ceil(filtered.length / rows),
    index = Math.min(page, Math.max(0, count - 1))
  return (
    <section className="ol-panel">
      <header>
        <h2>
          <ClipboardList />
          {compact ? '近期任务' : '项目任务'} · {feed.data?.pagination.total ?? '—'}
        </h2>
        <Coverage feed={feed} />
      </header>
      {!compact && (
        <div className="ol-filters">
          <label>
            <Search />
            <input
              type="search"
              aria-label="搜索任务"
              placeholder="ID、镜像、卡型、执行 ID"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setPage(0)
              }}
            />
          </label>
          <select
            aria-label="任务状态"
            value={state}
            onChange={(e) => {
              setState(e.target.value)
              setPage(0)
            }}
          >
            <option value="">全部状态</option>
            <option value="active">未终结</option>
            {Array.from(
              new Set(['queued', 'running', 'failed', ...items.map((t) => t.status)]),
            ).map((status) => (
              <option key={status} value={status}>
                {statusText(status)}
              </option>
            ))}
          </select>
          <select
            aria-label="运行时"
            value={runtime}
            onChange={(e) => {
              setRuntime(e.target.value)
              setPage(0)
            }}
          >
            <option value="">全部运行时</option>
            {['docker', 'kubernetes', 'fake'].map((rt) => (
              <option key={rt} value={rt}>
                {runType(rt)}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="ol-task-head">
        <span>任务 ID / 来源</span>
        <span>状态</span>
        <span>资源</span>
        <span>提交</span>
      </div>
      {filtered.slice(index * rows, (index + 1) * rows).map((task) => (
        <button
          key={task.id}
          className="ol-task"
          aria-pressed={selected === task.id}
          title={task.id}
          onClick={() => openTask(task.id)}
        >
          <span>
            <code>{task.id.slice(0, 8)}</code>
            <small>{runType(task.runtime_type)}</small>
          </span>
          <Badge value={task.status} />
          <span>
            {task.gpu_count} GPU<small>{task.cpu_millicores}m</small>
          </span>
          <time title={dateTime(task.created_at)}>{time(task.created_at)}</time>
        </button>
      ))}
      {feed.data && !filtered.length && (
        <Empty>{items.length ? '没有符合筛选条件的任务' : '尚无项目任务'}</Empty>
      )}
      {!compact && <Pages count={count} page={index} change={setPage} />}
    </section>
  )
}
