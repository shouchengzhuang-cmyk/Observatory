import type { Jump } from './AtlasChart'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowRightLeft,
  Download,
  History as Clock,
  Pause,
  Play,
  Radar,
  RefreshCw,
  Square,
  Zap,
} from 'lucide-react'
import {
  active,
  api,
  faultNames,
  fmt,
  message,
  seconds,
  states,
  url,
  type Action,
  type Catalog,
  type Config,
  type Entry,
  type Fault,
  type Sample,
  type Snapshot,
  type Summary,
} from './model'
import { Library, Plan, PlanStats } from './Plan'
import Editor, { FaultSelect } from './Editor'
import { Charts, MetricsStrip, Topology } from './Charts'
import { Compare, Dialog, History, Report, Timeline } from './Inspect'
import './storm.css'

type Batch = { first: string; config: Config; second?: string }
type Modal = '历史记录' | '实验对照' | '报告与导出' | '注入故障'
const finished = (r: Summary) => r.status === 'completed'
export default function Storm() {
  const [catalog, catalogue] = useState<Catalog>(),
    [draft, edit] = useState<Config>(),
    [runs, history] = useState<Summary[]>([])
  const [run, update] = useState<Snapshot>(),
    [received, append] = useState<Entry[]>([]),
    [loaded, done] = useState(false)
  const [modal, open] = useState<Modal>(),
    [busy, pending] = useState(false),
    [error, warn] = useState(''),
    [offline, disconnect] = useState('')
  const [revision, reload] = useState(0),
    [batch, pair] = useState<Batch>(),
    [compare, versus] = useState<[string, string]>()
  const [focus, select] = useState(''),
    [index, seek] = useState(-1),
    [scale, resize] = useState(1),
    [fault, choose] = useState<Fault>('latency'),
    [duration, delay] = useState(1500)
  const [injection, arm] = useState<{ run: string; worker: string; replica: string }>()
  const locked = useRef(false),
    generation = useRef(0),
    cursor = useRef(0),
    form = useRef<HTMLFormElement>(null)
  const [link, trace] = useState<Jump>()
  const [historic, historyMode] = useState(false)
  const [viewVersion, resetPanels] = useState(0)
  const runId = run?.run_id
  const running = active(run)
  const replay = !!run && !running && loaded
  // The history window must not shift under a selected sample as pages arrive.
  const loadingHistory = historic && !running && !loaded
  const events = loadingHistory ? [] : received
  const track = useMemo(
    () =>
      events
        .filter((e) => e.kind === 'sample')
        .map((e) => ({ seq: e.seq, sample: e.detail as Sample })),
    [events],
  )
  const position = replay && index >= 0 ? Math.min(index, track.length - 1) : track.length - 1
  const past = replay && index >= 0 && track.length > 0
  // The events page can contain a sample taken after the preceding state request.
  // Use that entire frame until the snapshot catches up, including during pauses.
  const frame = track[position]
  const useFrame = past || (running && run?.watermark != null && frame?.seq > run.watermark)
  const sample = useFrame ? frame.sample : run?.sample
  const visible = useMemo(
    () => (past ? events.filter((e) => e.seq <= track[position].seq) : events),
    [past, position, track, events],
  )
  const observed = sample?.observation_ms ?? (useFrame ? undefined : run?.observation_ms)
  const paused = run?.status === 'paused' && !offline
  const target = sample?.replicas.find((r) => r.replica_id === focus) ?? sample?.replicas[0]

  const commandable = run?.status === 'running' && !offline && !busy
  const cleared = !past && !running && run?.consistency?.cleared === true
  const armed =
    injection &&
    injection.run === runId &&
    injection.worker === target?.worker_id &&
    injection.replica === target?.replica_id &&
    commandable
  function switchTo(s?: Snapshot, archived = false) {
    arm(undefined)
    trace(undefined)
    historyMode(archived)
    open(undefined)
    resetPanels(++generation.current)
    cursor.current = 0
    append([])
    done(false)
    seek(-1)
    select('')
    update(s)
    disconnect('')
    if (s) {
      edit(s.config)
      resize(s.config.replicas)
      remember(s)
    }
  }
  function remember(s: Summary) {
    const {
      run_id,
      experiment_id,
      created_at,
      preset,
      policy,
      status,
      elapsed_ms,
      observation_ms,
      load_hash,
      metrics,
    } = s
    history((list) => [
      {
        run_id,
        experiment_id,
        created_at,
        preset,
        policy,
        status,
        elapsed_ms,
        observation_ms,
        load_hash,
        metrics,
      },
      ...list.filter((x) => x.run_id !== run_id),
    ])
  }
  async function guard(fn: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    pending(true)
    warn('')
    try {
      await fn()
    } catch (e) {
      pair(undefined)
      warn(message(e))
    } finally {
      locked.current = false
      pending(false)
      reload((n) => n + 1)
    }
  }
  function sync(signal?: AbortSignal) {
    void guard(async () => {
      const c = await api<Catalog>('/catalog', signal)
      const { runs: list } = await api<{ runs: Summary[] }>('/runs', signal)
      const current = list.find(active)
      const snapshot = current ? await api<Snapshot>(url(current.run_id), signal) : undefined
      if (signal?.aborted) return
      catalogue(c)
      history(list)
      choose(c.faults[0])
      disconnect('')
      if (snapshot) switchTo(snapshot)
      else if (!draft) edit(c.presets[0].config)
    })
  }
  useEffect(() => {
    document.title = 'STORM · Observatory'
    sync()
  }, [])
  async function start(config: Config, secondOf?: string) {
    if (!catalog) return
    const first = config.preset === '07' && !secondOf
    const body = first ? { ...config, policy: 'pack' as const } : config
    const s = await api<Snapshot>('/runs', undefined, { token: catalog.token, body })
    switchTo(s)
    versus(undefined)
    pair(
      first
        ? { first: s.run_id, config }
        : secondOf
          ? { first: secondOf, config, second: s.run_id }
          : undefined,
    )
  }
  function submit() {
    if (!draft || !form.current?.reportValidity() || running || batch) return
    if (
      draft.nodes * draft.replicas > 12 ||
      draft.faults.some((f) => Number(f.replica_id.slice(1)) > draft.nodes * draft.replicas)
    ) {
      warn('请检查副本总数与计划目标。')
      return
    }
    void guard(() => start(draft))
  }
  function action(body: Action) {
    if (!catalog || !runId || !running || locked.current) return
    if (body.action === 'stop') pair(undefined)
    open(undefined)
    void guard(async () => {
      const result = await api<Snapshot>(url(runId) + '/actions', undefined, {
        token: catalog.token,
        body,
      })
      if (result.run_id !== runId) throw Error('操作响应不属于当前实验。')
      update(result)
      remember(result)
    })
  }
  useEffect(() => {
    if (!runId || busy) return
    const controller = new AbortController(),
      signal = controller.signal
    const version = generation.current
    const stale = () => signal.aborted || generation.current !== version || locked.current
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const snapshot = await api<Snapshot>(url(runId!), signal)
        if (stale()) return
        if (snapshot.run_id !== runId) throw Error('实验标识不一致，已停止更新。')
        const page = await api<{ events: Entry[]; more: boolean }>(
          url(runId!) + '/events?after=' + cursor.current + '&limit=500',
          signal,
        )
        if (stale()) return
        if (page.more && !page.events.length) throw Error('事件分页未前进，保留上次读数。')
        let after = cursor.current
        for (const e of page.events) {
          if (!Number.isSafeInteger(e.seq) || e.seq !== after + 1)
            throw Error('事件顺序异常，保留上次读数。')
          after = e.seq
        }
        cursor.current = after
        if (page.events.length) append((old) => old.concat(page.events))
        update(snapshot)
        disconnect('')
        if (page.more || active(snapshot)) {
          timer = setTimeout(poll, page.more ? 70 : 650)
          return
        }
        done(true)
        remember(snapshot)
        if (batch && finished(snapshot)) {
          if (!batch.second && batch.first === runId) {
            pair(undefined)
            void guard(() => start({ ...batch.config, policy: 'spread' }, batch.first))
          } else if (batch.second === runId) {
            pair(undefined)
            versus([batch.first, runId])
            open('实验对照')
          }
        } else if (batch) pair(undefined)
      } catch (e) {
        if (stale()) return
        disconnect(message(e))
        timer = setTimeout(poll, 2200)
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [runId, revision, busy, batch])
  const lock = busy || running || !!batch
  const preset = catalog?.presets.find((p) => p.id === draft?.preset)
  const title = batch ? (batch.second ? 'B · Spread' : 'A · Pack') : run ? run.policy : undefined
  const status = offline
    ? '同步中断'
    : loadingHistory
      ? '读取历史 · ' + received.length + ' 条事件'
      : past
        ? '历史回放'
        : run
          ? (states[run.status] ?? run.status)
          : '配置中'
  return (
    <main className="storm">
      <header className="st-bar">
        <div className="st-brand">
          <Radar size={24} />
          Observatory <b>STORM</b>
        </div>
        <span>
          隔离演练　/　{run?.engine ?? catalog?.engine ?? '—'} ·{' '}
          {run?.network ?? catalog?.network ?? '—'}
        </span>
        <nav>
          <button disabled={busy} onClick={() => sync()} title="重新同步">
            <RefreshCw />
            同步
          </button>
          <button disabled={!catalog || busy} onClick={() => open('历史记录')}>
            <Clock />
            历史
          </button>
          <button
            disabled={runs.filter(finished).length < 2}
            onClick={() => {
              versus(undefined)
              open('实验对照')
            }}
          >
            <ArrowRightLeft />
            对照
          </button>
          <button disabled={!run} onClick={() => open('报告与导出')}>
            <Download />
            报告与导出
          </button>
        </nav>
      </header>
      {(error || offline || run?.error) && (
        <div className="st-banner" role="alert">
          <AlertTriangle />
          {offline || error || run?.error}
          <button onClick={() => sync()} disabled={busy}>
            重新同步
          </button>
        </div>
      )}
      {draft && catalog ? (
        <div className="st-body">
          <aside className="st-sidebar">
            <form ref={form} onSubmit={(e) => e.preventDefault()}>
              <Editor
                key={runId ?? draft.preset}
                catalog={catalog}
                config={draft}
                set={edit}
                locked={lock}
                onEdit={() => {
                  if (run) switchTo()
                  warn('')
                }}
              />
            </form>
            <div className="st-actions">
              {running ? (
                <>
                  <button
                    disabled={busy || !['paused', 'running'].includes(run!.status)}
                    onClick={() =>
                      action({ action: run?.status === 'paused' ? 'resume' : 'pause' })
                    }
                  >
                    {run?.status === 'paused' ? (
                      <>
                        <Play />
                        继续
                      </>
                    ) : (
                      <>
                        <Pause />
                        暂停
                      </>
                    )}
                  </button>
                  <button
                    className="st-danger"
                    disabled={busy || run?.status === 'stopping'}
                    onClick={() => action({ action: 'stop' })}
                  >
                    <Square />
                    停止{batch ? ' A/B' : ''}
                  </button>
                </>
              ) : (
                <button className="st-primary" disabled={lock} onClick={submit}>
                  <Play />
                  {busy
                    ? '提交中…'
                    : draft.preset === '07'
                      ? '顺序运行 A/B'
                      : run
                        ? '重新运行'
                        : '启动演练'}
                </button>
              )}
            </div>
          </aside>
          <div className="st-main">
            <div className="st-run st-line">
              <div>
                <h1>{preset?.name ?? draft.preset}</h1>
                <span>
                  {historic && '历史记录 · '}
                  {title} {run ? '· ' + run.run_id.slice(-8) : ''}
                  {'　'}
                  {draft.pattern === 'atlas'
                    ? draft.atlas_csv
                      ? '自定义 PAI 转换'
                      : '内置 PAI 转换'
                    : '合成负载'}{' '}
                  · 仿真
                </span>
              </div>
              <div>
                {past && <button onClick={() => seek(-1)}>返回结果</button>}
                <span className="st-status" data-active={running && !offline}>
                  {status}
                  {sample ? (running ? ' · 快照 ' : ' · ') + seconds(sample.elapsed_ms) : ''}
                </span>
              </div>
            </div>
            {run ? (
              <>
                {(paused || observed != null) && (
                  <div className="st-clock">
                    {paused && (
                      <span role="status">
                        已暂停发压
                        {sample == null
                          ? '，等待在途请求快照。'
                          : sample.inflight === 0
                            ? '，当前无在途请求。'
                            : `，${sample.inflight} 个在途请求继续执行。`}
                      </span>
                    )}
                    {observed != null && (
                      <small>
                        速率按含暂停的观察时长 {seconds(observed)} 计算 · 时间轴仅计运行时间
                      </small>
                    )}
                  </div>
                )}
                <MetricsStrip sample={sample} stream={draft.stream} />
              </>
            ) : (
              <PlanStats config={draft} />
            )}
            {/* Reset heatmap, playback and trace even when reopening the same archived run. */}
            <div className="st-grid" key={viewVersion}>
              <div className="st-visuals">
                <Topology
                  jump={trace}
                  recent={running && !offline ? events : []}
                  released={cleared}
                  windowRows={
                    running || replay ? track.slice(Math.max(0, position - 35), position + 1) : []
                  }
                  sample={sample}
                  config={draft}
                  focus={target?.replica_id ?? ''}
                  select={select}
                />
                {target && (
                  <div className="st-target">
                    <span>
                      <b>{target.replica_id}</b> · {target.profile}　完成 {target.completed}　队列{' '}
                      {target.queued}{' '}
                      {target.faults.map((f) => faultNames[f as Fault] ?? f).join(' / ')}
                    </span>
                    {running && (
                      <>
                        <select
                          disabled={!commandable}
                          aria-label="调整每节点副本"
                          value={scale}
                          onChange={(e) => resize(+e.target.value)}
                        >
                          {[1, 2, 3]
                            .filter((i) => i * draft.nodes <= 12)
                            .map((i) => (
                              <option key={i} value={i}>
                                {i} / 节点
                              </option>
                            ))}
                        </select>
                        <button
                          disabled={!commandable}
                          onClick={() => action({ action: 'scale', replicas: scale })}
                        >
                          扩缩容
                        </button>
                        <button
                          className="st-danger"
                          disabled={!commandable || !catalog.faults.length}
                          onClick={() => {
                            arm({
                              run: run!.run_id,
                              worker: target.worker_id,
                              replica: target.replica_id,
                            })
                            open('注入故障')
                          }}
                        >
                          <Zap />
                          注入故障
                        </button>
                      </>
                    )}
                  </div>
                )}
                {run ? (
                  <Charts
                    stream={draft.stream}
                    track={track}
                    events={events}
                    index={position}
                    replay={replay && !busy}
                    seek={seek}
                  />
                ) : (
                  <Plan config={draft} />
                )}
              </div>
              {run ? (
                <Timeline link={link} run={run} events={visible} onFocus={select} />
              ) : (
                <Library
                  catalog={catalog}
                  config={draft}
                  select={(c) => {
                    warn('')
                    edit(c)
                  }}
                  locked={lock}
                />
              )}
            </div>
          </div>
        </div>
      ) : (
        !error && <div className="st-empty">正在连接本地演练服务…</div>
      )}
      {modal && (
        <Dialog title={modal} close={() => open(undefined)}>
          {modal === '历史记录' && (
            <>
              <p>
                打开记录只读取快照与事件。重新运行会生成新实验。
                {lock && '当前演练结束后可切换记录。'}
              </p>
              <History
                runs={runs}
                locked={lock}
                select={(id) =>
                  void guard(async () => {
                    const s = await api<Snapshot>(url(id))
                    if (id !== s.run_id) throw Error('实验身份错误')
                    switchTo(s, true)
                    open(undefined)
                  })
                }
              />
            </>
          )}
          {modal === '实验对照' && <Compare runs={runs.filter(finished)} initial={compare} />}
          {modal === '报告与导出' && run && (
            <Report
              run={run}
              events={events}
              jump={(l) => {
                open(undefined)
                seek(-1)
                trace(l)
                select(l.replica ?? '')
              }}
            />
          )}
          {modal === '注入故障' && catalog && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (target && armed)
                  action({
                    action: 'inject',
                    kind: fault,
                    replica_id: target.replica_id,
                    duration_ms: duration,
                  })
              }}
            >
              <p>
                目标 {injection?.worker} / {injection?.replica} ·
                在当前隔离实验中生效。节点故障会影响同节点副本。
                {batch && '手动故障无法自动复现至另一策略。'}
              </p>
              <div className="st-fields">
                <label>
                  故障类型
                  <FaultSelect options={catalog.faults} value={fault} change={choose} />
                </label>
                <label>
                  持续时间 · ms
                  <input
                    type="number"
                    min={200}
                    max={15000}
                    required
                    value={Number.isFinite(duration) ? duration : ''}
                    onChange={(e) => delay(e.target.valueAsNumber)}
                  />
                </label>
              </div>
              {!armed && <p role="alert">目标或连接状态发生变化，请关闭并重新选择。</p>}
              <button className="st-danger" disabled={busy || !armed}>
                确认注入
              </button>
            </form>
          )}
        </Dialog>
      )}
    </main>
  )
}
