import { useEffect, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Boxes,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  Cpu,
  Database,
  HardDrive,
  HeartPulse,
  LockKeyhole,
  MemoryStick,
  Network,
  Server,
} from 'lucide-react'
import {
  dateTime,
  instant,
  number,
  partial,
  runType,
  statusText,
  time,
  useFeed,
  type Connected,
  type Feed,
  type Page,
  type Quota,
  type Select,
  type Service,
  type Task,
  type Worker,
} from './LiveData'

export function Fresh({ feed }: { feed: Feed<unknown> }) {
  if (!feed.path) return <span className="ol-muted">权限受限</span>
  if (feed.error)
    return (
      <span role="status" className="ol-warning">
        {feed.error}
        {feed.stamp && ' · 已过期 ' + time(feed.stamp)}
      </span>
    )
  return (
    <span className="ol-muted" title="浏览器最近一次成功读取">
      {feed.stamp ? time(feed.stamp) : '读取中…'}
    </span>
  )
}
export function Coverage({ feed }: { feed: Feed<Page<unknown>> }) {
  const d = feed.data
  return (
    <span className="ol-cover">
      {d && partial(d) && (
        <span className="ol-warning">
          已读 {d.items.length} / {d.pagination.total} · 仅统计已读
        </span>
      )}
      <Fresh feed={feed} />
    </span>
  )
}
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="ol-empty">
      <CircleDot size={15} />
      {children}
    </div>
  )
}
export function Pages({
  count,
  page,
  change,
}: {
  count: number
  page: number
  change: (page: number) => void
}) {
  if (count <= 1) return null
  return (
    <div className="ol-pages">
      <button disabled={page === 0} aria-label="上一页" onClick={() => change(page - 1)}>
        <ChevronLeft />
      </button>
      {page + 1} / {count}
      <button disabled={page + 1 >= count} aria-label="下一页" onClick={() => change(page + 1)}>
        <ChevronRight />
      </button>
    </div>
  )
}
export function Badge({ value }: { value: string }) {
  const good = ['running', 'online', 'ready', 'healthy', 'succeeded', 'ok'].includes(value)
  const bad = ['failed', 'offline', 'timed_out', 'unhealthy'].includes(value)
  const wait = [
    'waiting',
    'pending',
    'queued',
    'starting',
    'scheduling',
    'retrying',
    'degraded',
    'draining',
  ].includes(value)
  return (
    <span
      className="ol-badge"
      data-tone={good ? 'good' : bad ? 'bad' : wait ? 'warn' : 'quiet'}
      title={value}
    >
      {statusText(value)}
    </span>
  )
}
export function Meter({
  name,
  value,
  total,
  unit = '',
}: {
  name: string
  value: number
  total: number | null
  unit?: string
}) {
  return (
    <div
      className="ol-meter"
      data-full={name !== '在线节点' && total != null && value >= total && value > 0}
    >
      <div>
        <span>{name}</span>
        <b>
          {number(value)}{' '}
          <em>
            / {total === null ? '不限' : number(total)} {unit}
          </em>
        </b>
      </div>
      {total !== null && total > 0 ? (
        <progress value={value} max={total} aria-label={name} />
      ) : (
        <hr />
      )}
    </div>
  )
}
function capacity(node: Worker) {
  if (node.status !== 'online') return statusText(node.status)
  if (node.overcommitted) return '超配'
  if (node.running_tasks >= node.concurrency) return '执行槽已满'
  return '有空余执行槽'
}
function CardSlots({ node }: { node: Worker }) {
  if (!node.gpu_count) return <span className="ol-muted">未报告 GPU 库存</span>
  if (node.gpu_count > 16)
    return <Meter name="GPU 预留" value={node.reserved_gpus} total={node.gpu_count} />
  return (
    <div
      className="ol-cards"
      title="每格一张，填色表示预留数量，不代表设备编号"
      aria-label={'预留 ' + node.reserved_gpus + ' 张，共 ' + node.gpu_count + ' 张'}
    >
      {Array.from({ length: node.gpu_count }, (_, idx) => (
        <i key={idx} data-used={idx < node.reserved_gpus}>
          <Cpu size={16} />
          {node.gpu_count <= 4 && <small>{idx < node.reserved_gpus ? '预留' : '空闲'}</small>}
        </i>
      ))}
    </div>
  )
}
export function NodeCard({
  node,
  open,
  selected,
}: {
  node: Worker
  open: () => void
  selected: boolean
}) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) setNow(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [])
  const age = Math.max(0, Math.floor((now - instant(node.last_heartbeat_at).getTime()) / 1000))
  return (
    <button className="ol-node" onClick={open} aria-pressed={selected}>
      <span className="ol-heading">
        <Server />
        <b>{node.id}</b>
        <Badge value={node.status} />
        <ArrowUpRight />
      </span>
      <span className="ol-meta">
        <span>{node.gpu_model ?? 'GPU'} · 已预留</span>
        <b>
          {node.reserved_gpus} / {node.gpu_count}
        </b>
      </span>
      <CardSlots node={node} />
      <span className="ol-meta">
        <span>
          CPU {number(node.reserved_cpu)}/{number(node.cpu_allocatable_millicores / 1000)} 核
        </span>
        <span>
          内存 {number(node.reserved_memory_mb / 1024)}/{number(node.memory_allocatable_mb / 1024)}{' '}
          GiB
        </span>
      </span>
      <span className="ol-meta ol-bottom">
        <span>
          {capacity(node)} · {node.running_tasks}/{node.concurrency}
        </span>
        <span title={dateTime(node.last_heartbeat_at)}>
          <HeartPulse key={node.last_heartbeat_at} />
          {Number.isFinite(age) ? age + 's 前' : '心跳未知'}
        </span>
      </span>
    </button>
  )
}
export function Fleet({ workers }: { workers: Worker[] }) {
  const sum = (get: (worker: Worker) => number) => workers.reduce((total, w) => total + get(w), 0)
  return (
    <div className="ol-capacity">
      <div>
        <Server />
        <Meter
          name="在线节点"
          value={workers.filter((w) => w.status === 'online').length}
          total={workers.length}
        />
      </div>
      <div>
        <Cpu />
        <Meter
          name="GPU 预留"
          value={sum((w) => w.reserved_gpus)}
          total={sum((w) => w.gpu_count)}
          unit="卡"
        />
      </div>
      <div>
        <Database />
        <Meter
          name="CPU 预留"
          value={sum((w) => w.reserved_cpu)}
          total={sum((w) => w.cpu_allocatable_millicores) / 1000}
          unit="核"
        />
      </div>
      <div>
        <MemoryStick />
        <Meter
          name="内存预留"
          value={sum((w) => w.reserved_memory_mb) / 1024}
          total={sum((w) => w.memory_allocatable_mb) / 1024}
          unit="GiB"
        />
      </div>
    </div>
  )
}

import { DeviceArchive } from './DeviceHistoryArchive'
import { capacityOnly, DeviceHistory, type DeviceSample } from './DeviceHistory'
import './DeviceHistory.css'
type Devices = {
  worker_id: string
  inventory_generation: number
  inventory_updated_at: string
  truncated: boolean
  items: DeviceSample[]
}
export function NodeDetail({
  node,
  session,
  refresh,
  tasks,
  openTask,
}: { node: Worker; tasks: Task[] } & Connected & Pick<Select, 'openTask'>) {
  const devices = useFeed<Devices>(
    session,
    'api/v1/observatory/workers/' + encodeURIComponent(node.id) + '/devices',
    refresh,
  )
  const current = devices.data?.worker_id === node.id ? devices.data : undefined
  const linked = tasks.filter((t) => t.worker_id === node.id)
  const reported = node.cpu_allocatable_millicores / 1000,
    available = node.memory_allocatable_mb
  const labels = Object.entries(node.labels)
  return (
    <section className="ol-panel">
      <header>
        <h2>
          <Server />
          {node.id}
        </h2>
        <Badge value={node.status} />
      </header>
      <p>
        {node.node_name ?? node.hostname} · {node.runtime_types.map(runType).join(' / ')} ·{' '}
        {capacity(node)}
        {node.drain_reason && ' · ' + node.drain_reason}
      </p>
      <p>
        上次心跳 {dateTime(node.last_heartbeat_at)} · 库存 #{node.inventory_generation} ·{' '}
        {dateTime(node.inventory_updated_at)}
      </p>
      <div className="ol-stats">
        <Meter name="GPU" value={node.reserved_gpus} total={node.gpu_count} />
        <Meter name="CPU 核" value={node.reserved_cpu} total={reported} />
        <Meter name="内存 MiB" value={node.reserved_memory_mb} total={available} />
        <Meter name="执行槽" value={node.running_tasks} total={node.concurrency} />
      </div>
      <p>
        库存总量 {number(node.cpu_total_millicores / 1000)} 核 · {number(node.memory_total_mb)} MiB
      </p>
      <p>
        可分配量减预留后，GPU 余 {node.gpu_count - node.reserved_gpus} 卡，CPU 余{' '}
        {number(reported - node.reserved_cpu)} 核，内存余{' '}
        {number(available - node.reserved_memory_mb)} MiB。在线且有空余槽仍须通过具体任务约束。
      </p>
      <header>
        <h3>
          <Cpu />
          设备清单
        </h3>
        <Fresh feed={devices} />
      </header>
      {current && current.inventory_generation !== node.inventory_generation ? (
        <p className="ol-warning">节点与设备的库存代次不一致，等待下轮核对。</p>
      ) : (
        current && (
          <>
            <p>
              库存 #{current.inventory_generation} · 设备预留不含外部插件分配，显存值取自库存采样。
            </p>
            <div className="ol-devices">
              {current.items.map((d) => (
                <article
                  key={[
                    session.project.id,
                    node.id,
                    node.worker_session_id,
                    d.vendor,
                    d.device_key ?? d.device_index,
                    d.model,
                    d.fake,
                    d.accelerator_kind,
                    d.kubernetes_resource_name,
                    d.kubernetes_node_name,
                    d.compute_arch,
                    JSON.stringify(d.capabilities),
                  ].join('/')}
                  data-used={d.reserved}
                >
                  <div className="ol-heading">
                    <Cpu />
                    <b>
                      #{d.device_index} {d.model}
                    </b>
                    <Badge value={d.health} />
                  </div>
                  <p>
                    {d.vendor} · {d.accelerator_kind} ·{' '}
                    {d.fake ? 'Fake 库存' : capacityOnly(d) ? '插件容量槽' : '设备上报'}
                  </p>
                  <small>
                    {capacityOnly(d) ? (
                      <>
                        声明容量 {d.memory_total_mb > 0 ? d.memory_total_mb + ' MiB' : '未知'} ·
                        显存占用未知
                      </>
                    ) : (
                      <>
                        显存空闲 {d.memory_free_mb ?? '—'} / {d.memory_total_mb} MiB
                      </>
                    )}
                    <br />
                    库存采集 {dateTime(d.last_seen_at)}
                  </small>
                  {d.task_id ? (
                    <button className="ol-link" onClick={() => openTask(d.task_id!)}>
                      任务 {d.task_id.slice(0, 8)}
                      <ArrowUpRight />
                    </button>
                  ) : (
                    <p>{d.reserved ? '已预留 · 无可见关联任务' : '无设备级预留'}</p>
                  )}
                  {devices.stamp && !capacityOnly(d) && (
                    <DeviceHistory device={d} stamp={devices.stamp} stale={!!devices.error} />
                  )}
                  {d.device_key && !d.fake && !capacityOnly(d) && (
                    <DeviceArchive
                      session={session}
                      worker={node.id}
                      device={d}
                      deviceKey={d.device_key}
                    />
                  )}
                </article>
              ))}
            </div>
            {current.items.length === 0 && <Empty>当前代没有设备记录</Empty>}
            {current.truncated && <p className="ol-warning">设备清单已截断</p>}
          </>
        )
      )}
      <h3>节点标签与污点</h3>
      <div className="ol-tags">
        {labels.map(([k, v]) => (
          <code key={k}>
            {k}={v}
          </code>
        ))}
        {node.taints.map((t, i) => (
          <code key={i}>{JSON.stringify(t)}</code>
        ))}
        {!labels.length && !node.taints.length && <small>未设置</small>}
      </div>
      <h3>当前项目关联任务 · {linked.length}</h3>
      {linked.map((t) => (
        <button className="ol-list" key={t.id} onClick={() => openTask(t.id)}>
          <code>{t.id.slice(0, 8)}</code>
          {t.gpu_count} GPU <Badge value={t.status} />
          <ArrowUpRight />
        </button>
      ))}
    </section>
  )
}

const quotaRows = [
  ['队列', 'queued_tasks', 'max_queued_tasks'],
  ['运行任务', 'running_tasks', 'max_running_tasks'],
  ['GPU', 'reserved_gpus', 'max_gpus'],
  ['CPU · m', 'reserved_cpu_millicores', 'max_cpu_millicores'],
  ['内存 · MiB', 'reserved_memory_mb', 'max_memory_mb'],
  ['服务', 'service_count', 'max_services'],
  ['副本', 'service_replicas', 'max_service_replicas'],
  ['产物 · B', 'artifact_bytes', 'max_artifact_bytes'],
  ['NVIDIA', 'reserved_nvidia_gpus', 'max_nvidia_gpus'],
  ['昇腾 NPU', 'reserved_ascend_npus', 'max_ascend_npus'],
]
export function Quotas({ quota, compact = false }: { quota: Feed<Quota>; compact?: boolean }) {
  const d = quota.data
  return (
    <section className="ol-panel">
      <header>
        <h2>
          <HardDrive />
          项目配额
        </h2>
        <Fresh feed={quota} />
      </header>
      {!quota.path ? (
        <Empty>仅项目管理员和所有者可查看</Empty>
      ) : (
        d && (
          <>
            <div className="ol-budget">
              {quotaRows.slice(0, compact ? 6 : quotaRows.length).map(([name, field, limit]) => {
                const value = Number(d.state[field]) + Number(d.state['service_' + field] ?? 0)
                return (
                  <Meter
                    key={field}
                    name={name}
                    value={value}
                    total={d.limits[limit] === null ? null : Number(d.limits[limit])}
                  />
                )
              })}
            </div>
            {!compact && (
              <p>
                资源含任务及服务预留。结算日 {d.state.accounting_date} · 已结算{' '}
                {d.state.daily_settled_cost} · 预留 {d.state.daily_reserved_cost} · 日上限{' '}
                {d.limits.daily_cost_limit ?? '不限'}
              </p>
            )}
          </>
        )
      )}
    </section>
  )
}

type Replicas = {
  service_id: string
  items: Array<{
    id: string
    ordinal: number
    health: string
    status: string
    worker_id: string | null
    active_requests: number
    last_health_at: string | null
    health_failure_count: number
  }>
}
export function ServiceDetail({
  service,
  session,
  refresh,
  openNode,
  access,
}: { service: Service; access: boolean } & Connected & Pick<Select, 'openNode'>) {
  const replicas = useFeed<Replicas>(
    session,
    'api/v1/services/' + encodeURIComponent(service.id) + '/replicas',
    refresh,
  )
  const rows = replicas.data?.service_id === service.id ? replicas.data.items : undefined
  return (
    <section className="ol-panel">
      <header>
        <h2>
          <Network />
          {service.name}
        </h2>
        <Badge value={service.status} />
      </header>
      <p>
        {service.model} · {service.runtime} · {runType(service.runtime_type)} · 代次{' '}
        {service.generation}
      </p>
      <p>
        每副本 {service.gpu_count} GPU · {service.cpu_millicores}m CPU · {service.memory_mb} MiB ·
        TP {service.tensor_parallel_size}
      </p>
      <p>
        健康 / 实际 / 目标　{service.healthy_replicas} / {service.actual_replicas} /{' '}
        {service.desired_replicas} · {dateTime(service.updated_at)}
      </p>
      {(service.error_message || service.scheduling_reason) && (
        <p className="ol-warning">{service.error_message || service.scheduling_reason}</p>
      )}
      <header>
        <h3>副本与在途请求</h3>
        <Fresh feed={replicas} />
      </header>
      {rows?.length === 0 && <Empty>没有已登记副本</Empty>}
      {rows?.map((row) => (
        <article className="ol-replica" key={row.id}>
          <div className="ol-heading">
            <b>
              #{row.ordinal} · {row.id.slice(0, 8)}
            </b>
            <Badge value={row.status} />
            <Badge value={row.health} />
          </div>
          <p>
            {row.active_requests} 个在途请求 · 健康检查失败 {row.health_failure_count} 次 ·{' '}
            {dateTime(row.last_health_at)}
          </p>
          {access && row.worker_id && (
            <button className="ol-link" onClick={() => openNode(row.worker_id!)}>
              {row.worker_id}
              <ArrowUpRight />
            </button>
          )}
        </article>
      ))}
    </section>
  )
}
export function Services({
  feed,
  open,
  compact = false,
}: {
  feed: Feed<Page<Service>>
  open: (id: string) => void
  compact?: boolean
}) {
  const [page, setPage] = useState(0)
  const items = feed.data?.items ?? []
  const size = compact ? 3 : 12,
    count = Math.ceil(items.length / size),
    index = Math.min(page, Math.max(0, count - 1))
  return (
    <section className="ol-panel">
      <header>
        <h2>
          <Boxes />
          推理服务 · {feed.data?.pagination.total ?? '—'}
        </h2>
        <Coverage feed={feed} />
      </header>
      {!feed.path && <Empty>此身份没有模型读取权限</Empty>}
      {feed.data && items.length === 0 && <Empty>当前项目未部署推理服务</Empty>}
      {items.slice(index * size, (index + 1) * size).map((s) => (
        <button className="ol-list" key={s.id} onClick={() => open(s.id)}>
          <span>
            {s.name}
            <small>{s.model}</small>
          </span>
          <span>
            {s.healthy_replicas}/{s.actual_replicas}/{s.desired_replicas}
            <small>健康 / 实际 / 目标</small>
          </span>
          <Badge value={s.status} />
          <ArrowUpRight />
        </button>
      ))}
      <Pages count={count} page={index} change={setPage} />
    </section>
  )
}
export function Restricted() {
  return (
    <div className="ol-empty">
      <LockKeyhole />
      全局库存受限
    </div>
  )
}
