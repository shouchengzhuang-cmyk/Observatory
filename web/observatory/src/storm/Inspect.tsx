import AtlasChart, { type Jump } from './AtlasChart'
import Teach from '../learn/Teach'
import { PairTrend } from './PairTrend'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ListFilter, Search, X } from 'lucide-react'
import {
  active,
  displayKind,
  api,
  fmt,
  label,
  message,
  safeJson,
  seconds,
  states,
  url,
  type Comparison,
  type Entry,
  type Snapshot,
  type Summary,
} from './model'

export function Dialog({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const root = ref.current!
    root.showModal()
    return () => root.close()
  }, [])
  return (
    <dialog className="st-dialog" aria-label={title} ref={ref} onCancel={close}>
      <div className="st-line">
        <h2>{title}</h2>
        <button aria-label="关闭" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}

function Evidence({ entry }: { entry: Entry }) {
  const d = entry.detail
  const candidates = Array.isArray(d.candidates)
    ? d.candidates.filter((c) => c && typeof c.replica_id === 'string')
    : []
  const keys: Record<string, string> = {
    queue_ms: '入口排队',
    engine_queue_ms: '引擎排队',
    ttft_ms: '首 Token',
    tpot_ms: 'TPOT',
    e2e_ms: '端到端',
    duration_ms: '持续',
    recovery_ms: displayKind(entry) === 'heal' ? '撤销耗时' : '恢复',
  }
  return (
    <div className="st-evidence">
      <p>
        {[d.request_id, d.tenant, d.worker_id, d.replica_id, d.policy, d.status]
          .filter((v) => typeof v === 'string')
          .join(' · ')}
      </p>
      {typeof d.fault_id === 'string' && <p>故障编号 · {d.fault_id}</p>}
      {displayKind(entry) === 'heal' && <p>已撤销，待核验。尚未确认副本恢复。</p>}
      {entry.kind === 'baseline' && <p>注入前基线，供核对受影响副本和资源状态。</p>}
      {typeof d.job_id === 'string' && <p>作业 · {d.job_id}</p>}
      {typeof d.trace_id === 'string' && <p>Trace · {d.trace_id}</p>}
      {entry.kind === 'retry' && d.reason === 'before_forward' ? (
        <p>转发前副本失去准入资格，排除该副本后重新选路一次。</p>
      ) : (
        typeof d.reason === 'string' && <p>{d.reason}</p>
      )}
      {entry.kind === 'route' && d.attempt === 2 && <p>第 2 次选路</p>}
      {Object.entries(keys)
        .filter(([key]) =>
          key === 'engine_queue_ms' ? typeof d[key] === 'number' : Object.hasOwn(d, key),
        )
        .map(([key, label]) => (
          <div key={key} className="st-line">
            <small>{label}</small>
            <span>{typeof d[key] === 'number' ? fmt(d[key]) + ' ms' : '—'}</span>
          </div>
        ))}
      {!!candidates.length && (
        <div>
          {candidates.map((c, i) => (
            <div className="st-candidate" key={i} data-won={c.replica_id === d.replica_id}>
              <div className="st-line">
                <b>
                  {c.worker_id} / {c.replica_id}
                </b>
                <strong>{c.eligible === false ? '排除' : fmt(c.score, 3)}</strong>
              </div>
              <p>{typeof c.reason === 'string' ? c.reason : ''}</p>
            </div>
          ))}
        </div>
      )}
      <details>
        <summary>事件字段</summary>
        <pre>{safeJson(d)}</pre>
      </details>
    </div>
  )
}

const groups: Record<string, string[]> = {
  全部: [],
  调度: ['placement', 'route', 'retry', 'arrival', 'scale'],
  故障: ['baseline', 'fault', 'heal', 'recovery', 'lease', 'consistency'],
  请求: ['request'],
}
export function Timeline({
  link,
  events,
  run,
  onFocus,
}: {
  events: Entry[]
  run?: Snapshot
  link?: Jump
  onFocus: (id: string) => void
}) {
  const [exact, match] = useState(false)
  const [group, choose] = useState('全部'),
    [search, filter] = useState(''),
    [pin, setPin] = useState<number>(),
    [limit, show] = useState(60)
  useEffect(() => {
    if (link) {
      match(true)
      filter(link.request)
      choose('全部')
      setPin(link.seq)
      show(60)
    }
  }, [link])
  const rows = useMemo(
    () =>
      events
        .filter(
          (e) =>
            e.kind !== 'sample' &&
            (!groups[group].length || groups[group].includes(e.kind)) &&
            (!search ||
              (exact
                ? e.detail.request_id === search || e.detail.trace_id === search
                : safeJson(e.detail).toLowerCase().includes(search.toLowerCase()))),
        )
        .reverse(),
    [events, group, search, exact],
  )
  const selected = rows.find((e) => e.seq === pin)
  const trace = selected?.detail.request_id || selected?.detail.trace_id
  return (
    <section className="st-events">
      <div className="st-line">
        <h2>
          <ListFilter />
          事件与追踪
        </h2>
        <small>{rows.length} 条</small>
      </div>
      <div className="st-tabs">
        {Object.keys(groups).map((g) => (
          <button
            key={g}
            aria-pressed={g === group}
            onClick={() => {
              choose(g)
              show(60)
              setPin(undefined)
            }}
          >
            {g}
          </button>
        ))}
      </div>
      <label className="st-search">
        <Search />
        <input
          type="search"
          aria-label="筛选事件"
          placeholder="请求、租户或副本 ID"
          value={search}
          onChange={(e) => {
            match(false)
            filter(e.target.value)
            show(60)
          }}
        />
      </label>
      {selected && (
        <article className="st-detail">
          <div className="st-line">
            <strong>事件 #{selected.seq}</strong>
            <button aria-label="取消固定" onClick={() => setPin(undefined)}>
              <X />
            </button>
          </div>
          {trace != null && (
            <button
              onClick={() => {
                match(true)
                filter(String(trace))
                choose('全部')
              }}
            >
              追踪同一请求
            </button>
          )}
          <Evidence entry={selected} />
          {run && !active(run) && (
            <Teach
              key={selected.seq}
              label="讲解此事件"
              source={() => ({
                mode: 'storm',
                events: JSON.parse(safeJson(rows.slice().reverse())),
                seq: selected.seq,
              })}
            />
          )}
        </article>
      )}
      <div className="st-list">
        {!rows.length && (
          <div className="st-empty">
            {run ? '当前筛选与时点暂无事件' : '选择预设后启动演练，或打开历史记录。'}
          </div>
        )}
        {rows.slice(0, limit).map((e) => {
          const d = e.detail
          const info = [
            d.request_id ?? d.job_id,
            d.replica_id ?? d.worker_id,
            e.kind === 'retry' && d.reason === 'before_forward'
              ? '转发前失去准入'
              : (d.kind ?? d.reason ?? d.status),
            d.recovery_ms != null ? String(d.recovery_ms) + ' ms' : null,
          ]
            .filter((x) => x != null)
            .join(' · ')
          return (
            <button
              key={e.seq}
              data-kind={displayKind(e)}
              aria-pressed={e.seq === pin}
              onClick={() => {
                setPin(e.seq === pin ? undefined : e.seq)
                if (typeof d.replica_id === 'string') onFocus(d.replica_id)
              }}
            >
              <small>{seconds(e.at_ms)}</small>
              <b>{states[displayKind(e)] ?? e.kind}</b>
              <span title={info}>{info || '#' + e.seq}</span>
            </button>
          )
        })}
        {rows.length > limit && <button onClick={() => show(limit + 60)}>更早事件</button>}
      </div>
    </section>
  )
}

export function History({
  runs,
  select,
  locked,
}: {
  runs: Summary[]
  select: (id: string) => void
  locked: boolean
}) {
  return (
    <div className="st-history">
      {!runs.length && <p>本地暂无实验记录。</p>}
      {runs.map((r) => (
        <div key={r.run_id}>
          <button disabled={locked} onClick={() => select(r.run_id)}>
            <strong>{label(r)}</strong>
            <small>
              {states[r.status] ?? r.status} · {seconds(r.elapsed_ms)} · {fmt(r.metrics.rps)} req/s
            </small>
          </button>
          {!active(r) && (
            <a
              href={'/api/storm' + url(r.run_id) + '/export?format=zip'}
              download={'storm-' + r.run_id + '.zip'}
            >
              ZIP
            </a>
          )}
        </div>
      ))}
    </div>
  )
}

export function Compare({ runs, initial }: { runs: Summary[]; initial?: [string, string] }) {
  const [left, A] = useState(initial?.[0] ?? runs[1]?.run_id),
    [right, B] = useState(initial?.[1] ?? runs[0]?.run_id)
  const [data, set] = useState<Comparison>(),
    [error, warn] = useState('')
  useEffect(() => {
    set(undefined)
    warn('')
    if (!left || !right || left === right) return
    const c = new AbortController()
    api<Comparison>('/compare?' + new URLSearchParams({ left, right }), c.signal)
      .then((d) => {
        if (!c.signal.aborted && d.left.run_id === left && d.right.run_id === right) set(d)
      })
      .catch((e) => {
        if (!c.signal.aborted) warn(message(e))
      })
    return () => c.abort()
  }, [left, right])
  const selectors = [A, B].map((choose, i) => (
    <label key={i}>
      {i ? 'B' : 'A'}
      <select value={i ? right : left} onChange={(e) => choose(e.target.value)}>
        {runs.map((r) => (
          <option key={r.run_id} value={r.run_id}>
            {label(r)}
          </option>
        ))}
      </select>
    </label>
  ))
  const metrics: [string, (r: Summary) => number | null][] = [
    ['吞吐 req/s', (r) => r.metrics.rps],
    ['达标 req/s', (r) => r.metrics.goodput],
    ['输出 Token/s', (r) => r.metrics.tokens_s],
    ['SLA 达标 %', (r) => r.metrics.sla_rate * 100],
    ['错误 %', (r) => r.metrics.error_rate * 100],
    ['超时 %', (r) => r.metrics.timeout_rate * 100],
    ['入口排队 P95 ms', (r) => r.metrics.queue_ms.p95],
    ['端到端 P95 ms', (r) => r.metrics.e2e_ms.p95],
    ['首 Token P95 ms', (r) => r.metrics.ttft_ms.p95],
    ['TPOT P95 ms', (r) => r.metrics.tpot_ms.p95],
    ['ITL P95 ms', (r) => r.metrics.itl_ms.p95],
  ]
  if (data && [data.left, data.right].some((r) => r.metrics.engine_queue_ms?.p95 != null)) {
    metrics.push(['引擎排队 P95 ms', (r) => r.metrics.engine_queue_ms?.p95 ?? null])
  }
  return (
    <>
      <div className="st-fields">{selectors}</div>
      {runs.length < 2 || left === right ? (
        <p>请先完成两次不同的实验。</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p>读取对照…</p>
      ) : (
        <>
          <p className={!data.same_load ? 'st-warn' : ''}>
            {data.same_load
              ? '负载摘要一致 · 仍需核对故障与运行环境'
              : '负载不同 · 仅并列展示，不能归因于策略'}
          </p>
          <PairTrend
            key={data.left.run_id + ':' + data.right.run_id}
            left={data.left.run_id}
            right={data.right.run_id}
          />
          <table>
            <thead>
              <tr>
                <th>实验指标</th>
                <th>A · {data.left.policy}</th>
                <th>B · {data.right.policy}</th>
                <th>B − A</th>
              </tr>
            </thead>
            <tbody>
              {metrics.map(([name, get]) => {
                const a = get(data.left),
                  b = get(data.right)
                return (
                  <tr key={name}>
                    <td>{name}</td>
                    <td className="st-left">
                      {a != null && <progress max={Math.max(a, b ?? 0, 0.001)} value={a} />}
                      {fmt(a, 2)}
                    </td>
                    <td className="st-right">
                      {b != null && <progress max={Math.max(b, a ?? 0, 0.001)} value={b} />}
                      {fmt(b, 2)}
                    </td>
                    <td>{data.same_load && a != null && b != null ? fmt(b - a, 2) : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p>
            入口和引擎排队统计全部有效读数，含失败请求。其他延迟分位数仅统计成功请求。端到端含入口排队，首
            Token 从网关发起请求计至首个非空文本。
          </p>
          <p>百分比差异以百分点表示。缺测保留为 —。</p>
        </>
      )}
    </>
  )
}

function Consistency({ run }: { run: Snapshot }) {
  const data = run.consistency
  if (!data) return <p>当前无一致性结论</p>
  const final = data.final as Record<string, unknown> | undefined
  const released = data.released as Record<string, unknown> | undefined
  const early =
    run.status === 'stopped' &&
    data.cleared === true &&
    data.ok === false &&
    typeof data.unique_requests === 'number' &&
    typeof data.planned === 'number' &&
    data.unique_requests < data.planned
  const n = (x: unknown) => (typeof x === 'number' ? fmt(x, 0) : '—')
  return (
    <>
      <div className="st-audit">
        <span>
          一致性
          <b>
            {early ? '计划未完成' : data.ok === true ? '通过' : data.ok === false ? '未通过' : '—'}
          </b>
        </span>
        <span>
          唯一请求 / 计划
          <b>
            {n(data.unique_requests)} / {n(data.planned)}
          </b>
        </span>
        <span>
          已恢复 / 注入
          <b>
            {n(data.recovered)} / {n(data.injected)}
          </b>
        </span>
        <span>
          释放前后租约
          <b>
            {n(final?.active_leases)} → {n(released?.active_leases)}
          </b>
        </span>
        <span>
          残留进程<b>{n(data.live_processes)}</b>
        </span>
      </div>
      <p>
        资源回收 {data.cleared === true ? '已核验' : data.cleared === false ? '未通过' : '未核验'} ·
        残留请求 {n(released?.active_requests)} · 计费行 {n(released?.usage_rows)} · 清理异常{' '}
        {Array.isArray(data.cleanup_errors) ? data.cleanup_errors.length : n(data.cleanup_errors)} ·
        遥测异常 {n(data.telemetry_errors)}
      </p>
      {Array.isArray(data.cleanup_errors) && data.cleanup_errors.length > 0 && (
        <p role="alert">清理失败 · {data.cleanup_errors.map(String).join(' / ')}</p>
      )}
      {early ? (
        <p>本轮提前停止，未执行完整请求计划，整轮一致性未通过。资源回收已核验。</p>
      ) : (
        data.ok === false && (
          <p role="alert">核验未通过，请检查完成数量、活跃租约、请求与清理记录。</p>
        )
      )}
      <details>
        <summary>清理前后核对记录</summary>
        <pre>{safeJson(data)}</pre>
      </details>
    </>
  )
}

export function Report({
  run,
  events,
  jump,
}: {
  run: Snapshot
  events: Entry[]
  jump: (link: Jump) => void
}) {
  const origin = run.atlas?.provenance as Record<string, unknown> | undefined
  return (
    <>
      <p>
        {label(run)} · {states[run.status]} · {active(run) ? '运行快照' : '本地实验结果'}
      </p>
      <p>
        后端 {run.engine} / {run.network} · {run.atlas ? 'PAI 转换负载' : '合成负载'} · 不代表真实
        GPU 性能
      </p>
      <div className="st-tabs">
        {active(run) ? (
          <p>归档完成后可下载 JSON、CSV 或 ZIP。</p>
        ) : (
          ['json', 'csv', 'zip'].map((f) => (
            <a
              key={f}
              download={'storm-' + run.run_id + '.' + f}
              href={'/api/storm' + url(run.run_id) + '/export?format=' + f}
            >
              下载 {f.toUpperCase()}
            </a>
          ))
        )}
      </div>
      <h3>执行一致性</h3>
      {run.error && <p role="alert">{run.error}</p>}
      <Consistency run={run} />
      {run.atlas && (
        <>
          <h3>PAI · {run.atlas.source}</h3>
          {typeof origin?.attribution === 'string' && (
            <p>
              {origin.attribution} · {String(origin.license ?? '')} · 经筛选与时间转换
            </p>
          )}
          <AtlasChart atlas={run.atlas} events={events} jump={jump} />
          <details>
            <summary>转换、排除与数据来源</summary>
            <pre>
              {safeJson(run.atlas.provenance)}
              {'\n'}
              {safeJson(run.atlas.summary)}
            </pre>
          </details>
          <table>
            <thead>
              <tr>
                <th>作业</th>
                <th>GPU</th>
                <th>到达 ms</th>
                <th>开始 ms</th>
                <th>结束 ms</th>
                <th>节点 / 原因</th>
              </tr>
            </thead>
            <tbody>
              {run.atlas.jobs.map((j, i) => (
                <tr key={i}>
                  <td>{j.job_id}</td>
                  <td>{j.gpus}</td>
                  <td>{fmt(j.arrival_ms)}</td>
                  <td>{fmt(j.start_ms)}</td>
                  <td>{fmt(j.end_ms)}</td>
                  <td>{j.worker_id ?? j.reason ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <h3>运行清单</h3>
      <pre>
        {safeJson({
          run_id: run.run_id,
          experiment_id: run.experiment_id,
          load_hash: run.load_hash,
          config: run.config,
          metrics: run.metrics,
        })}
      </pre>
    </>
  )
}
