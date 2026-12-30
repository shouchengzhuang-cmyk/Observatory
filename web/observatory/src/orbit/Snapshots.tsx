import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Boxes,
  ChartNoAxesCombined,
  CircleCheck,
  Cpu,
  Database,
  Layers,
  ScanLine,
  Server,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import {
  api,
  captureName,
  captureUrl,
  fmt,
  label,
  message,
  numeric,
  short,
  signed,
  sources,
  stamp,
  v3,
  type Capture,
  type SnapshotEntry,
  type Status,
  type Trial,
} from './model'
import { Pager } from './Shared'

export function Setup({
  trial,
  status,
  collect,
  busy,
}: {
  trial: Trial
  status: Status
  collect: () => void
  busy: boolean
}) {
  if (trial.source === 'snapshot')
    return (
      <div className="orb-welcome">
        <div className="orb-flow">
          <div>
            <Server />
            <b>Mini</b>
            <small>{status.mini ? '控制面在线' : '控制面离线'}</small>
          </div>
          <ArrowRight />
          <div>
            <Boxes />
            <b>Scheduler Lab</b>
            <small>{status.lab ? '研究引擎可用' : '引擎不可用'}</small>
          </div>
          <ArrowRight />
          <div>
            <ShieldCheck />
            <b>Observatory</b>
            <small>人工审核与回滚</small>
          </div>
        </div>
        <div>
          <h1>比较两种策略在同一集群上的表现</h1>
          <p>先采集节点、资源预留和任务队列。Lab 独立仿真，Mini 在批准变更前沿用当前策略。</p>
          <div className="orb-row">
            <button
              type="button"
              className="orb-primary"
              disabled={busy || !status.mini}
              onClick={collect}
            >
              <ScanLine />
              读取集群快照
            </button>
            {status.policy && (
              <span>
                当前为 {label(status.policy.policy)} · v{status.policy.version}
              </span>
            )}
          </div>
        </div>
        <ul className="orb-guides">
          <li>
            <Database />
            <span>
              <b>已有数据</b>从左侧导入 Mini 快照、O6 设备历史或 STORM 归档。
            </span>
          </li>
          <li>
            <ChartNoAxesCombined />
            <span>
              <b>离线研究</b>选择合成负载、Lab 场景或 Alibaba PAI 轨迹。
            </span>
          </li>
        </ul>
      </div>
    )
  const { source, params } = trial
  const scene = status.scenarios.find((s) => s.id === trial.scenario)
  return (
    <div className="orb-block">
      <div className="orb-title">
        <h2>
          <Boxes />
          {sources[source]}
        </h2>
        <span className="orb-tag">仅研究 · SIMULATED</span>
      </div>
      {source === 'scenario' ? (
        <h1>{scene?.name ?? '未加载场景'}</h1>
      ) : (
        <>
          <div className="orb-stats">
            <div>
              <small>节点</small>
              <strong>{fmt(params.nodes)}</strong>
            </div>
            <div>
              <small>每节点卡数</small>
              <strong>{fmt(params.gpus_per_node)}</strong>
            </div>
            <div>
              <small>作业</small>
              <strong>{source === 'trace' ? 'PAI' : fmt(params.jobs)}</strong>
            </div>
            <div>
              <small>计划仿真</small>
              <strong>{trial.policies.length * trial.seeds.length}</strong>
            </div>
          </div>
          <p>
            {source === 'trace'
              ? '采用 Alibaba PAI v2020 中经过筛选的整卡 T4 作业，保留到达时刻、卡数和持续时间。筛选后的样本无法代表完整集群。'
              : 'Lab 按种子生成同一组异构任务。不同策略共用任务、容量和节点约束。'}
          </p>
          {params.fault_node && (
            <p className="orb-warn">
              {params.fault_node} 将于 {fmt(params.fault_at)} s 离线，计划于{' '}
              {fmt(params.recover_at)} s 恢复。
            </p>
          )}
        </>
      )}
      <h3>候选与基线</h3>
      <div className="orb-table">
        <table>
          <thead>
            <tr>
              <th>策略</th>
              <th>标识</th>
              <th>用途</th>
            </tr>
          </thead>
          <tbody>
            {trial.policies.map((p, i) => (
              <tr key={p}>
                <td>{label(p)}</td>
                <td>
                  <code>{p}</code>
                </td>
                <td>{i ? '候选' : '比较基线'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>Lab 原生策略按各自的拓扑、队列和抢占规则运行。本轮仅比较仿真结果，不能应用到 Mini。</p>
    </div>
  )
}

type Worker = Capture['snapshot']['workers'][number]
function state(w: Worker) {
  if (w.status === 'online') return '在线'
  if (w.status === 'offline') return '离线'
  if (typeof w.status === 'string') return w.status
  return w.schedulable ? '可调度' : '不可调度'
}
function freeMemory(devices: Worker['gpu_devices']) {
  if (!devices.every((d) => numeric(d.memory_free_mb))) return
  return devices.reduce((sum, d) => sum + d.memory_free_mb!, 0)
}
function inventory(w: Worker) {
  return w.gpu_devices
    .map((d, i) =>
      JSON.stringify([d.id ?? i, d.allocated, d.healthy, d.memory_free_mb, d.memory_total_mb]),
    )
    .sort()
    .join()
}
function stats(s: Capture) {
  const { workers, tasks } = s.snapshot
  const devices = workers.flatMap((w) => w.gpu_devices)
  return {
    在线或可调度节点: workers.filter((w) => w.status === 'online' || (!w.status && w.schedulable))
      .length,
    设备总数: devices.length,
    已预留卡: v3(s) ? devices.filter((d) => d.allocated).length : undefined,
    任务数: tasks.length,
    申请卡数: tasks.reduce((sum, t) => sum + (t.gpu_count ?? 0), 0),
    '总显存 · MiB': devices.reduce((n, d) => n + d.memory_total_mb, 0),
    '可用显存 · MiB': v3(s) ? freeMemory(devices) : undefined,
    异常设备: v3(s) ? devices.filter((d) => d.healthy === false).length : undefined,
  }
}

function Compare({ capture, entries }: { capture: Capture; entries: SnapshotEntry[] }) {
  const [id, select] = useState(capture.base_id ?? '')
  const [other, setOther] = useState<Capture>()
  const [error, warn] = useState('')
  useEffect(() => {
    if (!id) return
    const c = new AbortController()
    api<Capture>(captureUrl(id), undefined, c.signal)
      .then((data) => {
        if (!c.signal.aborted) setOther(data)
      })
      .catch((e) => {
        if (!c.signal.aborted) warn(message(e))
      })
    return () => c.abort()
  }, [id])
  const snapshots = entries.filter((s) => s.id !== capture.id)
  if (!snapshots.length) return null
  const before = other && stats(other)
  const after = stats(capture)
  const workers = new Map(other?.snapshot.workers.map((w) => [w.id, w]))
  const changed = capture.snapshot.workers.filter((w) => {
    const a = workers.get(w.id)
    return (
      !a ||
      state(a) !== state(w) ||
      a.reserved_cpu_millicores !== w.reserved_cpu_millicores ||
      a.reserved_memory_mb !== w.reserved_memory_mb ||
      inventory(a) !== inventory(w)
    )
  })
  const present = new Set(capture.snapshot.workers.map((w) => w.id))
  const missing = other?.snapshot.workers.filter((w) => !present.has(w.id))
  return (
    <div className="orb-snap-diff">
      <label>
        与历史快照比较
        <select
          value={id}
          onChange={(e) => {
            warn('')
            setOther(undefined)
            select(e.target.value)
          }}
        >
          <option value="">选择参照快照</option>
          {snapshots.map((s) => (
            <option key={s.id} value={s.id}>
              {captureName(s)}
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      {before && other && (
        <>
          <div className="orb-table">
            <table>
              <thead>
                <tr>
                  <th>资源</th>
                  <th>参照 · {short(other.id)}</th>
                  <th>当前 · {short(capture.id)}</th>
                  <th>差值</th>
                </tr>
              </thead>
              <tbody>
                {(Object.keys(after) as (keyof typeof after)[]).map((key) => {
                  const a = before[key],
                    b = after[key]
                  return (
                    <tr key={key}>
                      <td>{key}</td>
                      <td>{fmt(a)}</td>
                      <td>{fmt(b)}</td>
                      <td className={a !== b ? 'orb-warn' : ''}>
                        {numeric(a) && numeric(b) ? signed(b - a) : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p>
            按快照内节点标识匹配，新增或状态、设备、预留变化的节点有 {changed.length} 个，移除{' '}
            {missing?.length} 个。
          </p>
          {changed.length + (missing?.length ?? 0) > 0 && (
            <div className="orb-table orb-bounded">
              <table aria-label="节点差异">
                <thead>
                  <tr>
                    <th>节点</th>
                    <th>状态</th>
                    <th>卡数</th>
                    <th>可用显存 · MiB</th>
                    <th>预留 CPU · m</th>
                    <th>预留内存 · MiB</th>
                  </tr>
                </thead>
                <tbody>
                  {changed.map((w) => {
                    const a = workers.get(w.id)
                    return (
                      <tr key={w.id}>
                        <th>{w.id}</th>
                        <td>
                          {a ? state(a) : '新增'} → {state(w)}
                        </td>
                        <td>
                          {fmt(a?.gpu_devices.length)} → {fmt(w.gpu_devices.length)}
                        </td>
                        <td>
                          {fmt(a && v3(other) ? freeMemory(a.gpu_devices) : null)} →{' '}
                          {fmt(v3(capture) ? freeMemory(w.gpu_devices) : null)}
                        </td>
                        <td>
                          {fmt(a?.reserved_cpu_millicores)} → {fmt(w.reserved_cpu_millicores)}
                        </td>
                        <td>
                          {fmt(a?.reserved_memory_mb)} → {fmt(w.reserved_memory_mb)}
                        </td>
                      </tr>
                    )
                  })}
                  {missing?.map((w) => (
                    <tr key={w.id}>
                      <th>{w.id}</th>
                      <td colSpan={5}>已移除</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function Hardware({ workers, modern }: { workers: Worker[]; modern: boolean }) {
  const [page, go] = useState(0)
  const [id, select] = useState(workers[0]?.id)
  const picked = workers.find((w) => w.id === id)
  return (
    <div className="orb-block">
      <div className="orb-title">
        <h2>
          <Cpu />
          节点与设备
        </h2>
        <small>点击节点检查设备 · 预留量不代表实测利用率</small>
        <Pager page={page} go={go} total={workers.length} size={6} name="节点" />
      </div>
      <div className="orb-workers">
        {workers.slice(page * 6, page * 6 + 6).map((w) => {
          const devices = w.gpu_devices
          return (
            <button
              type="button"
              key={w.id}
              aria-pressed={w.id === id}
              onClick={() => select(w.id)}
            >
              <div className="orb-row">
                <Server />
                <b>{w.id}</b>
                <small
                  className={
                    w.status === 'online' || (!w.status && w.schedulable) ? 'orb-green' : 'orb-warn'
                  }
                >
                  {state(w)}
                </small>
                {w.overcommitted && <span className="orb-warn">超额预留</span>}
              </div>
              <div className="orb-slots">
                {devices.slice(0, 16).map((d, i) => (
                  <span
                    key={i}
                    data-state={d.healthy === false ? 'bad' : d.allocated ? 'held' : 'free'}
                  >
                    {i + 1}
                  </span>
                ))}
                {devices.length > 16 && <small>+{devices.length - 16}</small>}
                {!devices.length && <small>无加速卡</small>}
              </div>
              <small>
                {modern ? '预留 ' + devices.filter((d) => d.allocated).length + ' / ' : ''}
                {devices.length} 卡
                {modern && ' · 并发 ' + fmt(w.running_tasks) + ' / ' + fmt(w.concurrency)}
              </small>
              {modern && (
                <small>
                  CPU {fmt(w.reserved_cpu_millicores)} / {fmt(w.cpu_allocatable_millicores)} m<br />
                  内存 {fmt(w.reserved_memory_mb)} / {fmt(w.memory_allocatable_mb)} MiB
                </small>
              )}
            </button>
          )
        })}
      </div>
      {picked && (
        <>
          <div className="orb-table orb-bounded">
            <table>
              <thead>
                <tr>
                  <th>{picked.id}</th>
                  <th>类型 / 厂商</th>
                  <th>型号</th>
                  <th>可用 / 总显存 · MiB</th>
                  <th>健康状态</th>
                  <th>预留</th>
                </tr>
              </thead>
              <tbody>
                {picked.gpu_devices.map((d, i) => (
                  <tr key={i}>
                    <td>
                      {i + 1}
                      {modern && d.fake ? ' · Fake' : ''}
                    </td>
                    <td>
                      {String(d.kind ?? 'GPU').toUpperCase()} / {String(d.vendor ?? '—')}
                    </td>
                    <td>{String(d.model ?? '—')}</td>
                    <td>
                      {modern ? fmt(d.memory_free_mb) : '—'} / {fmt(d.memory_total_mb)}
                    </td>
                    <td>{d.health === 'healthy' ? '健康' : String(d.health ?? '—')}</td>
                    <td>{modern ? (d.allocated ? '已预留' : '未预留') : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {modern && picked.topology && Object.keys(picked.topology).length > 0 && (
            <small>
              拓扑 ·{' '}
              {Object.entries(picked.topology)
                .map(([k, v]) => k + ' = ' + v)
                .join(' / ')}
            </small>
          )}
        </>
      )}
    </div>
  )
}

function HistoricalEvents({ capture }: { capture: Capture }) {
  const [page, go] = useState(0)
  const events = capture.events ?? []
  const [index, select] = useState(Math.max(0, events.length - 1))
  const samples = events.filter((e) => e.event === 'o6')
  const selected = samples[index]
  const annotations = events.filter((e) => 'at_ms' in e)
  const note = capture.snapshot.quality?.approximations.at(-1)
  const peak = Math.max(...samples.map((e) => e.memory_free_mb), 1)
  if (selected) {
    const minimum = Math.min(...samples.map((e) => e.memory_free_mb))
    return (
      <section className="orb-archive" aria-label="O6 历史采样">
        <div className="orb-title">
          <h3>O6 设备历史</h3>
          <small>
            {samples.length} 次采样 · 最低可用显存 {fmt(minimum)} MiB
          </small>
        </div>
        <p>{note}</p>
        <div className="orb-samples" aria-hidden="true">
          {samples.map((point, i) => (
            <span
              key={i}
              data-active={i === index}
              data-min={minimum < peak && point.memory_free_mb === minimum}
              style={{ height: (100 * point.memory_free_mb) / peak + '%' }}
            />
          ))}
        </div>
        <label>
          按采样顺序查看可用显存
          <input
            type="range"
            min={0}
            max={samples.length - 1}
            value={index}
            onChange={(e) => select(+e.target.value)}
          />
        </label>
        <div className="orb-row" aria-live="polite">
          <b>第 {index + 1} 次</b>
          <span>{stamp(selected.time)}</span>
          <span>可用显存 {fmt(selected.memory_free_mb)} MiB</span>
          <span>
            设备利用率{' '}
            {numeric(selected.utilization_pct) ? fmt(selected.utilization_pct) + '%' : '—'}
          </span>
          <span>{selected.health === 'healthy' ? '健康' : String(selected.health)}</span>
        </div>
      </section>
    )
  }
  if (!annotations.length) return null
  const recoveries = annotations.filter((e) => e.event === 'recovery')
  return (
    <section className="orb-archive" aria-label="STORM 故障记录">
      <div className="orb-title">
        <h3>STORM 故障与恢复</h3>
        <small>
          {annotations.length - recoveries.length} 次故障 ·{' '}
          {recoveries.filter((e) => e.verified).length} 次已验证恢复
        </small>
        <Pager page={page} go={go} name="故障" total={annotations.length} size={6} />
      </div>
      <p>{note}</p>
      <div className="orb-table">
        <table aria-label="故障与恢复事件">
          <thead>
            <tr>
              <th>距开始 · ms</th>
              <th>事件</th>
              <th>类型</th>
              <th>故障编号</th>
              <th>关联节点</th>
              <th>恢复耗时 · ms</th>
              <th>恢复验证</th>
            </tr>
          </thead>
          <tbody>
            {annotations.slice(page * 6, page * 6 + 6).map((e, i) => (
              <tr key={i}>
                <th title={String(e.time)}>{fmt(e.at_ms)}</th>
                <td className={e.event === 'fault' ? 'orb-warn' : 'orb-green'}>
                  {e.event === 'fault' ? '故障' : '恢复'}
                </td>
                <td>{String(e.kind)}</td>
                <td>{String(e.fault_id)}</td>
                <td>{e.worker ?? '仅标注'}</td>
                <td>{fmt(e.recovery_ms)}</td>
                <td>{e.event === 'fault' ? '—' : e.verified ? '已验证' : '未验证'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <small>时间来自原演练记录，与调度仿真独立计时。恢复耗时不计入批任务 JCT。</small>
    </section>
  )
}

export function Snapshot({ capture, entries }: { capture: Capture; entries: SnapshotEntry[] }) {
  const [page, go] = useState(0)
  const { snapshot: s } = capture
  const modern = v3(capture)
  const hasQueueTime = modern && s.tasks.some((job) => !!job.queued_at)
  const quality = capture.quality ?? (modern ? s.quality : undefined)
  const counts = stats(capture)
  const issues = quality
    ? ([
        ['缺失', quality.missing],
        ['过滤', quality.filtered],
        ['近似', quality.approximations],
      ] as const)
    : []
  const count = issues.reduce((n, [, items]) => n + items.length, 0)
  return (
    <>
      <div className="orb-block">
        <div className="orb-title">
          <h2>
            <Database />
            集群快照 <code>{short(capture.id)}</code>
          </h2>
          <small>{stamp(capture.created_at)}</small>
          <span className="orb-tag">
            {capture.online ? '在线采集' : '离线研究'} ·{' '}
            {modern ? String(s.source) : s.contract_version.split('/').at(-1)}
          </span>
        </div>
        <div className="orb-stats">
          {Object.entries(counts)
            .slice(0, 4)
            .map(([name, value]) => (
              <div key={name}>
                <small>{name}</small>
                <strong>{fmt(value)}</strong>
              </div>
            ))}
        </div>
        <div className="orb-row">
          {quality ? (
            <span className={count ? 'orb-warn' : 'orb-green'}>
              {count ? <TriangleAlert /> : <CircleCheck />} 数据质量 · {count} 项说明
            </span>
          ) : (
            <small>兼容输入 · 缺少的预留与历史字段显示为 —</small>
          )}
          {modern && s.policy && (
            <small>
              采集时 {label(s.policy.policy)} · v{s.policy.version}
            </small>
          )}
          <small>来源 · {String(s.producer ?? '未提供')}</small>
        </div>
        {count > 0 && (
          <details>
            <summary>查看缺失、过滤与近似映射</summary>
            {issues.map(
              ([name, list]) =>
                list.length > 0 && (
                  <section key={name}>
                    <h3>
                      {name} · {list.length}
                    </h3>
                    <ul>
                      {list.map((item, i) => (
                        <li key={i}>
                          {item === 'The demo backlog is available at time zero.'
                            ? '演示队列内所有任务从仿真起点开始等待。'
                            : item}
                        </li>
                      ))}
                    </ul>
                  </section>
                ),
            )}
          </details>
        )}
        <details>
          <summary>采集信息与内容摘要</summary>
          <p>
            契约 {s.contract_version} · 采集 {String(s.captured_at ?? s.exported_at ?? '未提供')}
          </p>
          <code>{modern ? s.digest : entries.find((e) => e.id === capture.id)?.digest}</code>
          {capture.base_id && (
            <p>
              资源基线 <code>{capture.base_id}</code>
            </p>
          )}
          {capture.history_digest && (
            <p>
              历史输入摘要 <code>{capture.history_digest}</code>
            </p>
          )}
          {!!capture.events?.length && !capture.history_digest && (
            <pre>{JSON.stringify(capture.events, null, 2)}</pre>
          )}
        </details>
        {!!capture.events?.length && <HistoricalEvents capture={capture} />}
        <Compare capture={capture} entries={entries} />
      </div>
      <Hardware workers={s.workers} modern={modern} />
      <div className="orb-block">
        <div className="orb-title">
          <h2>
            <Layers />
            任务队列 · {s.tasks.length}
          </h2>
          <small>时长为仿真输入，超时为独立约束</small>
          <Pager page={page} go={go} total={s.tasks.length} size={10} name="任务" />
        </div>
        {s.tasks.length === 0 ? (
          <p>快照中没有可重放的任务。请检查过滤说明或采集新的队列。</p>
        ) : (
          <div className="orb-table">
            {modern && s.policy?.aging_interval_seconds && (
              <p>
                队列中的任务从仿真起点开始等待。原入队时间用于优先级老化排序，老化间隔{' '}
                {fmt(s.policy.aging_interval_seconds)} s。
              </p>
            )}
            <table>
              <thead>
                <tr>
                  <th>任务</th>
                  <th>状态</th>
                  <th>优先级</th>
                  <th>卡数</th>
                  <th>单卡显存 · MiB</th>
                  <th>到达</th>
                  {hasQueueTime && <th>原入队时间</th>}
                  <th>时长 · s</th>
                  <th>来源</th>
                  <th>超时 · s</th>
                </tr>
              </thead>
              <tbody>
                {s.tasks.slice(10 * page, 10 * page + 10).map((t) => (
                  <tr key={t.id}>
                    <td>{t.id}</td>
                    <td>{modern ? (t.status === 'queued' ? '排队中' : t.status) : '—'}</td>
                    <td>{fmt(t.priority)}</td>
                    <td>{fmt(t.gpu_count)}</td>
                    <td>{fmt(t.gpu_memory_mb)}</td>
                    <td>
                      {typeof t.arrival_time === 'string'
                        ? t.arrival_time
                        : fmt(t.arrival_time) + ' s'}
                    </td>
                    {hasQueueTime && <td>{t.queued_at ? stamp(t.queued_at) : '—'}</td>}
                    <td>{fmt(t.duration_seconds)}</td>
                    <td>
                      {modern
                        ? t.duration_source === 'demo'
                          ? '演示设定'
                          : t.duration_source
                        : '导入'}
                    </td>
                    <td>{modern ? fmt(t.timeout_seconds) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  )
}
