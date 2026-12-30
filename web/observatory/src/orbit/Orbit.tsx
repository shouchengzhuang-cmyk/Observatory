import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Database,
  Download,
  FileClock,
  FileText,
  FlaskConical,
  GanttChart,
  History,
  KeyRound,
  LoaderCircle,
  LogOut,
  Orbit as OrbitIcon,
  Power,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldCheck,
  Square,
  X,
} from 'lucide-react'
import {
  active,
  api,
  captureUrl,
  jsonFile,
  label,
  message,
  report,
  setProjectKey,
  short,
  sources,
  stamp,
  states,
  trialUrl,
  type Capture,
  type Experiment,
  type Options,
  type Policy,
  type SnapshotEntry,
  type Status,
  type Trial,
} from './model'
import Analysis from './Analysis'
import Control, { Approval, PolicyHistory, rollback, type Decision } from './Control'
import { initial, Inputs, ImportDialog } from './Inputs'
import { Dialog, Pager } from './Shared'
import { Setup, Snapshot } from './Snapshots'
import Timeline from './Timeline'
import './orbit.css'

const tabs = {
  data: { name: '输入快照', icon: Database },
  analysis: { name: '策略比较', icon: Scale },
  trace: { name: '决策轨迹', icon: GanttChart },
  control: { name: '验证与回滚', icon: ShieldCheck },
}
type View = keyof typeof tabs
type Modal = 'history' | 'audit' | 'import' | 'fault'
type Notice = { text: string; error?: boolean }

function RunHistory({
  items,
  open,
  close,
}: {
  items: Experiment[]
  open: (id: string) => void
  close: () => void
}) {
  const [query, setQuery] = useState('')
  const [page, go] = useState(0)
  const list = items.filter((r) =>
    [
      r.id,
      states[r.status],
      sources[r.request.source],
      r.request.scenario,
      ...r.request.policies,
      ...r.request.policies.map(label),
    ]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
  return (
    <Dialog title="实验历史" close={close}>
      <input
        type="search"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          go(0)
        }}
        placeholder="按实验 ID、来源、策略或状态查找"
        aria-label="搜索实验"
      />
      <div className="orb-title">
        <small>共 {list.length} 项 · 按创建时间倒序</small>
        <Pager page={page} size={7} total={list.length} go={go} name="历史" />
      </div>
      {list.slice(page * 7, page * 7 + 7).map((item) => (
        <button type="button" className="orb-history" key={item.id} onClick={() => open(item.id)}>
          <span>
            <b>
              {sources[item.request.source]} · {short(item.id)}
            </b>
            <small>
              {stamp(item.created_at)} · {item.request.policies.map(label).join(' / ')} ·{' '}
              {item.request.seeds.length} 个种子
            </small>
          </span>
          <span className={item.status === 'succeeded' ? 'orb-green' : 'orb-warn'}>
            {states[item.status]}
          </span>
        </button>
      ))}
      {!list.length && <p>没有匹配的实验记录。</p>}
    </Dialog>
  )
}

function Progress({
  run,
  disabled,
  cancel,
  retry,
}: {
  run: Experiment
  disabled: boolean
  cancel: () => void
  retry: () => void
}) {
  const { progress, status, error } = run
  return (
    <div className="orb-block">
      <div className="orb-title">
        <h2>
          <Activity />
          {states[status]}
        </h2>
        <code>{short(run.id)}</code>
        {active(run) ? (
          <button type="button" className="orb-danger" disabled={disabled} onClick={cancel}>
            <Square />
            取消实验
          </button>
        ) : (
          <button type="button" disabled={disabled} onClick={retry}>
            <RotateCcw />
            重试实验
          </button>
        )}
      </div>
      <progress
        value={progress.completed}
        max={Math.max(1, progress.total)}
        aria-label="实验进度"
      />
      <div className="orb-row">
        <span>
          {progress.completed} / {progress.total} 次仿真
        </span>
        {progress.policy && <span>{label(progress.policy)}</span>}
        {progress.seed != null && <span>种子 {progress.seed}</span>}
      </div>
      {error && (
        <p className="orb-coral" role="alert">
          {error.code} · {error.message}
        </p>
      )}
      <h3>执行日志</h3>
      <pre>{run.logs.join('\n') || '等待 Lab 进程返回进度…'}</pre>
    </div>
  )
}

function Workbench({
  initialStatus,
  disconnect,
}: {
  initialStatus: Status
  disconnect: () => void
}) {
  const [status, updateStatus] = useState(initialStatus)
  const [entries, snapshots] = useState<SnapshotEntry[]>([])
  const [capture, pick] = useState<Capture>()
  const [fault, sample] = useState<Capture>()
  const [trial, configure] = useState<Trial>(() => initial(initialStatus, 'snapshot'))
  const [revision, resetForm] = useState(0)
  const [items, history] = useState<Experiment[]>([])
  const [run, show] = useState<Experiment>()
  const [view, tab] = useState<View>('data')
  const [policy, choose] = useState('')
  const [seed, select] = useState(42)
  const [modal, open] = useState<Modal>()
  const [decision, review] = useState<Decision>()
  const [busy, pending] = useState('正在读取历史')
  const [notice, notify] = useState<Notice>()
  const [offline, lost] = useState('')
  const lock = useRef(false)
  const intent = useRef<{ key: string; id: string } | undefined>(undefined)
  const disabled = !!busy
  const running = active(run)
  const trials = run?.result?.results
  const current = trials?.find((r) => r.policy === policy && r.seed === seed) ?? trials?.[0]
  const demo = status.mode === 'demo'
  const live = status.policy
  const restore = rollback(live)

  async function guard(title: string, work: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    pending(title)
    notify(undefined)
    try {
      await work()
    } catch (e) {
      notify({ text: message(e), error: true })
    } finally {
      pending('')
      lock.current = false
    }
  }
  function draft(next: Trial) {
    configure(next)
    show(undefined)
    tab('data')
    sample(undefined)
    notify(undefined)
  }
  function selectCapture(data: Capture) {
    draft(initial(status, 'snapshot', data))
    pick(data)
    resetForm((n) => n + 1)
  }
  function selectRun(next: Experiment) {
    show(next)
    configure(next.request)
    resetForm((n) => n + 1)
    sample(undefined)
    select(next.request.seeds[0])
    const last = next.actions.findLast((a) => a.kind === 'preview' || a.kind === 'shadow')
    const target = last && 'candidate' in last.data ? 'mini-' + last.data.candidate : undefined
    const recommended = next.rating?.recommended
    choose(target ?? recommended ?? next.applicable[0] ?? next.request.policies[0])
    tab(next.result && next.actions.length ? 'control' : 'analysis')
  }
  async function loadRun(id: string, signal?: AbortSignal) {
    const next = await api<Experiment>(trialUrl(id), undefined, signal)
    const snapshot = next.request.snapshot_id
    const record = snapshot
      ? await api<Capture>(captureUrl(snapshot), undefined, signal)
      : undefined
    if (signal?.aborted) return
    pick(record)
    selectRun(next)
  }
  function openRun(id: string) {
    open(undefined)
    void guard('正在读取实验', () => loadRun(id))
  }
  async function loadSnapshots(signal?: AbortSignal) {
    const { items } = await api<{ items: SnapshotEntry[] }>('/snapshots', undefined, signal)
    if (!signal?.aborted) snapshots(items)
    return items
  }
  async function refresh() {
    const s = await api<Status>('/status')
    if (s.mode !== initialStatus.mode || (s.mode === 'connected' && s.requires_key && !s.mini)) {
      disconnect()
      return
    }
    updateStatus(s)
    if (run) show(await api<Experiment>(trialUrl(run.id)))
    await loadSnapshots()
    lost('')
  }
  useEffect(() => {
    const c = new AbortController()
    async function resume() {
      const [list, previous] = await Promise.all([
        loadSnapshots(c.signal),
        api<{ items: Experiment[] }>('/experiments', undefined, c.signal),
      ])
      if (c.signal.aborted) return
      if (previous.items.length) await loadRun(previous.items[0].id, c.signal)
      else if (list.length) {
        const record = await api<Capture>(captureUrl(list[0].id), undefined, c.signal)
        if (!c.signal.aborted) selectCapture(record)
      }
    }
    void guard('正在读取历史', resume)
    return () => c.abort()
  }, [])

  const runId = run?.id
  useEffect(() => {
    if (!running || !runId || disabled) return
    const c = new AbortController()
    let timer: number
    async function poll() {
      let delay = 700
      try {
        if (!document.hidden) {
          const next = await api<Experiment>(trialUrl(runId!), undefined, c.signal)
          if (c.signal.aborted) return
          lost('')
          if (!active(next)) {
            selectRun(next)
            return
          }
          show(next)
        }
      } catch (e) {
        if (c.signal.aborted) return
        lost(message(e))
        delay = 3500
      }
      if (!c.signal.aborted) timer = window.setTimeout(poll, delay)
    }
    void poll()
    return () => {
      c.abort()
      clearTimeout(timer)
    }
  }, [running, runId, disabled])

  function collect() {
    void guard('正在读取 Mini 一致性快照', async () => {
      selectCapture(await api<Capture>('/snapshots', {}))
      await loadSnapshots()
    })
  }
  function upload(kind: 'import' | 'o6' | 'storm', file: File, snapshotId?: string) {
    open(undefined)
    void guard('正在校验研究数据', async () => {
      if (file.size > 8 * 1024 ** 2) throw new Error('文件超过 8 MiB。')
      const text = await file.text()
      let data: unknown
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error('无法解析 JSON，请检查文件内容和编码。')
      }
      if (!data || typeof data !== 'object' || Array.isArray(data))
        throw new Error('请选择包含完整 JSON 对象的文件。')
      const key = { import: 'snapshot', o6: 'history', storm: 'archive' }[kind]
      // Preserve JSON number tokens such as 0.0, included in the producer's digest.
      const base = snapshotId ? ',"snapshot_id":' + JSON.stringify(snapshotId) : ''
      const body = '{"' + key + '":' + text + base + '}'
      if (new Blob([body]).size > 8 * 1024 ** 2) throw new Error('导入请求超过 8 MiB。')
      selectCapture(await api<Capture>('/snapshots/' + kind, body))
      await loadSnapshots()
    })
  }
  function launch(input: Trial) {
    void guard('正在提交实验', async () => {
      selectRun(
        await api<Experiment>('/experiments', {
          ...input,
          options: input.options ?? { goal: 'latency' },
        }),
      )
    })
  }
  function operation(kind: 'cancel' | 'retry' | 'evaluate', options?: Options) {
    if (!run) return
    void guard(
      {
        cancel: '正在取消实验',
        retry: '正在重试实验',
        evaluate: '正在重新评价',
      }[kind],
      async () => {
        const next = await api<Experiment>(
          trialUrl(run.id) + '/' + kind,
          options ? { options } : {},
        )
        if (kind === 'evaluate') {
          show(next)
          if (next.rating?.recommended) choose(next.rating.recommended)
          configure(next.request)
          notify({ text: '已按新目标重新评价。' })
        } else if (next.status === 'succeeded' && !next.result) await loadRun(next.id)
        else selectRun(next)
      },
    )
  }
  function verify(kind: 'preview' | 'shadow' | 'replay') {
    if (!run || !current) return
    if (kind === 'replay' && !demo) return
    void guard(
      {
        preview: '正在核对变更范围',
        shadow: '正在比较影子决策',
        replay: 'Mini 正在调度并执行隔离负载',
      }[kind],
      async () => {
        await api(
          trialUrl(run.id) + '/' + kind,
          kind === 'replay' ? {} : { policy: current.policy },
        )
        await refresh()
      },
    )
  }
  function approve(d: Decision) {
    review(undefined)
    const apply = d.kind === 'apply'
    void guard(apply ? '正在提交策略变更' : '正在恢复上一策略', async () => {
      // Reuse one id for explicit retries after an unconfirmed write.
      const key = [d.kind, d.id, d.to, d.version].join('/')
      if (intent.current?.key !== key) intent.current = { key, id: crypto.randomUUID() }
      const response = await api<Policy>(apply ? trialUrl(d.id) + '/apply' : '/policy/rollback', {
        ...(apply ? { policy: 'mini-' + d.to } : { experiment_id: d.id }),
        expected_version: d.version,
        request_id: intent.current.id,
        confirm: true,
      })
      const text =
        (apply ? '已应用' : '已回滚到') + ' ' + label(response.policy) + ' · v' + response.version
      intent.current = undefined
      try {
        await refresh()
        notify({ text })
      } catch {
        updateStatus((s) => ({ ...s, policy: null }))
        notify({
          text: text + '。状态读取失败，请刷新后再操作。',
          error: true,
        })
      }
    })
  }
  function simulateFault() {
    open(undefined)
    if (!demo || !run) return
    void guard('正在执行隔离节点故障与恢复', async () => {
      sample(await api<Capture>('/snapshots/fault', { experiment_id: run.id }))
      await refresh()
    })
  }
  function close() {
    open(undefined)
    review(undefined)
  }
  return (
    <div className="orb">
      <header className="orb-head">
        <a className="orb-logo" href="/">
          <img src="./mark.svg" alt="" />
          Observatory
        </a>
        <a href="/">
          <FlaskConical />
          调度实验室
        </a>
        <span className="orb-active">
          <OrbitIcon />
          ORBIT 调度研究
        </span>
        <span className="orb-spacer" />
        <span className="orb-service" data-up={status.mini}>
          Mini {status.mini ? '在线' : '离线'}
        </span>
        <span className="orb-service" data-up={status.lab}>
          Lab {status.lab ? '就绪' : '不可用'}
        </span>
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            void guard('正在读取实验历史', async () => {
              history((await api<{ items: Experiment[] }>('/experiments')).items)
              open('history')
            })
          }
        >
          <History />
          实验历史
        </button>
        <button
          type="button"
          disabled={disabled}
          title="刷新状态"
          aria-label="刷新状态"
          onClick={() => void guard('正在刷新状态', refresh)}
        >
          <RefreshCw />
        </button>
        {!demo && (
          <button type="button" onClick={disconnect} disabled={disabled}>
            <LogOut />
            断开
          </button>
        )}
      </header>
      <div className="orb-context">
        <span className="orb-tag">{demo ? '隔离演示 · FAKE_RUNTIME' : '已授权项目'}</span>
        {live ? (
          <>
            <span>
              Mini 生效策略{' '}
              <strong>
                {label(live.policy)} · v{live.version}
              </strong>
            </span>
            <small>
              {live.writable ? '允许人工变更' : '只读'} ·{' '}
              {live.mode === 'global' ? '项目全局' : live.mode}
            </small>
          </>
        ) : (
          <span>无法核对当前策略</span>
        )}
        <span className="orb-spacer" />
        {busy && (
          <span role="status">
            <LoaderCircle className="orb-spin" />
            {busy}
          </span>
        )}
        <button type="button" disabled={!live || disabled} onClick={() => open('audit')}>
          <FileClock />
          策略审计
        </button>
        <button
          type="button"
          className="orb-danger"
          disabled={!restore || disabled || !status.mini}
          onClick={() => review(restore)}
        >
          <RotateCcw />
          回滚策略
        </button>
      </div>
      {status.problem && (
        <div className="orb-alert" role="status">
          {status.problem}
        </div>
      )}
      {offline && (
        <div className="orb-alert" role="alert">
          {offline} 正在重试进度查询。
        </div>
      )}
      {notice && (
        <div
          className="orb-alert"
          role={notice.error ? 'alert' : 'status'}
          data-error={notice.error}
        >
          {notice.error ? <AlertTriangle /> : <CheckCircle2 />}
          {notice.text}
          <button type="button" aria-label="关闭消息" onClick={() => notify(undefined)}>
            <X />
          </button>
        </div>
      )}
      <div className="orb-layout">
        <Inputs
          key={revision}
          status={status}
          trial={trial}
          locked={disabled || running}
          capture={capture}
          entries={entries}
          change={draft}
          collect={collect}
          download={(id) =>
            void guard('正在导出快照', () =>
              jsonFile('ORBIT-snapshot-' + id, captureUrl(id) + '/export'),
            )
          }
          upload={() => open('import')}
          start={launch}
          load={(id) =>
            void guard('正在加载快照', async () =>
              selectCapture(await api<Capture>(captureUrl(id))),
            )
          }
        />
        <main>
          <div className="orb-tabs" role="navigation" aria-label="研究步骤">
            {(Object.keys(tabs) as View[]).map((key) => {
              const { icon: Icon, name } = tabs[key]
              return (
                <button
                  type="button"
                  key={key}
                  aria-current={view === key ? 'page' : undefined}
                  disabled={key !== 'data' && (key === 'analysis' ? !run : !current)}
                  onClick={() => tab(key)}
                >
                  <Icon />
                  {key === 'data' && trial.source !== 'snapshot' ? '输入配置' : name}
                </button>
              )
            })}
          </div>
          {run && (
            <div className="orb-run">
              <span>
                <code title={run.id}>{short(run.id)}</code>
                <small>
                  {stamp(run.created_at)} · {states[run.status]}
                </small>
              </span>
              {current && (
                <>
                  <select
                    aria-label="分析策略"
                    disabled={disabled}
                    value={current.policy}
                    onChange={(e) => choose(e.target.value)}
                  >
                    {run.request.policies.map((p) => (
                      <option key={p} value={p}>
                        {label(p)}
                        {p === run.baseline ? ' · 基线' : ''}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="分析种子"
                    disabled={view === 'control'}
                    title={view === 'control' ? '控制面复验与首个种子的仿真对照' : undefined}
                    value={view === 'control' ? run.request.seeds[0] : current.seed}
                    onChange={(e) => select(+e.target.value)}
                  >
                    {run.request.seeds.map((s) => (
                      <option key={s} value={s}>
                        种子 {s}
                      </option>
                    ))}
                  </select>
                </>
              )}
              <span className="orb-spacer" />
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  void guard('正在导出实验', () => jsonFile('ORBIT-' + run.id, trialUrl(run.id)))
                }
              >
                <Download />
                实验 JSON
              </button>
              {current && (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void guard('正在导出报告', () => report(run.id))}
                >
                  <FileText />
                  实验报告
                </button>
              )}
            </div>
          )}
          {view === 'data' ? (
            trial.source === 'snapshot' && capture ? (
              <Snapshot key={capture.id} capture={capture} entries={entries} />
            ) : (
              <Setup trial={trial} status={status} collect={collect} busy={disabled} />
            )
          ) : (
            run &&
            (!current ? (
              <Progress
                run={run}
                disabled={disabled}
                cancel={() => operation('cancel')}
                retry={() => operation('retry')}
              />
            ) : view === 'analysis' ? (
              <Analysis
                key={run.id}
                run={run}
                current={current}
                choose={choose}
                busy={disabled}
                evaluate={(opts) => operation('evaluate', opts)}
                inspect={() => tab('trace')}
                verify={() => tab('control')}
              />
            ) : view === 'trace' ? (
              <Timeline
                key={run.id + '-' + current.seed + '-' + current.policy}
                run={run}
                current={current}
              />
            ) : (
              <Control
                run={run}
                selected={current}
                status={status}
                capture={capture}
                busy={disabled}
                perform={verify}
                review={review}
                fault={() => open('fault')}
                showFault={selectCapture}
                faultSample={fault}
                choose={choose}
                collect={collect}
              />
            ))
          )}
          {run && current && (
            <details className="orb-block">
              <summary>执行日志与参数</summary>
              <pre>{run.logs.join('\n')}</pre>
              <pre>{JSON.stringify(run.request, null, 2)}</pre>
              <button
                type="button"
                disabled={disabled || !status.lab}
                onClick={() => operation('retry')}
              >
                <RotateCcw />
                按原参数重新运行
              </button>
            </details>
          )}
        </main>
      </div>
      {modal === 'history' && <RunHistory items={items} close={close} open={openRun} />}
      {modal === 'import' && <ImportDialog close={close} submit={upload} entries={entries} />}
      {modal === 'audit' && live && <PolicyHistory policy={live} close={close} open={openRun} />}
      {modal === 'fault' && demo && (
        <Dialog title="隔离节点故障演练" close={close}>
          <p>
            本次操作将让演示节点短暂离线，记录故障时的资源状态并恢复节点。该过程可能影响正在排队的演示任务。
          </p>
          <footer>
            <button type="button" onClick={close}>
              取消
            </button>
            <button type="button" className="orb-danger" onClick={simulateFault}>
              <Power />
              确认演练
            </button>
          </footer>
        </Dialog>
      )}
      {decision && (
        <Approval decision={decision} demo={demo} close={close} approve={() => approve(decision)} />
      )}
    </div>
  )
}

export default function Orbit() {
  const [status, ready] = useState<Status>()
  const [error, warn] = useState('')
  const [busy, pending] = useState(true)
  const key = useRef<HTMLInputElement>(null)
  function disconnect() {
    setProjectKey('')
    location.replace('/orbit')
  }
  useEffect(() => {
    document.title = 'Observatory · ORBIT 调度研究'
    const c = new AbortController()
    const forget = () => setProjectKey('')
    const restore = (e: PageTransitionEvent) => {
      if (e.persisted) disconnect()
    }
    window.addEventListener('pagehide', forget)
    window.addEventListener('pageshow', restore)
    api<Status>('/status', undefined, c.signal)
      .then(ready)
      .catch((e) => warn(message(e)))
      .finally(() => pending(false))
    return () => {
      c.abort()
      forget()
      window.removeEventListener('pagehide', forget)
      window.removeEventListener('pageshow', restore)
    }
  }, [])
  async function connect() {
    const input = key.current
    if (busy || !input || !input.value.trim() || !window.isSecureContext) return
    pending(true)
    warn('')
    setProjectKey(input.value.trim())
    input.value = ''
    try {
      const next = await api<Status>('/status')
      if (next.mode !== 'connected' || !next.mini)
        throw new Error('无法验证当前项目，请检查 Mini 服务与身份权限。')
      ready(next)
    } catch (e) {
      setProjectKey('')
      warn(message(e))
    } finally {
      pending(false)
    }
  }
  if (status && !(status.mode === 'connected' && status.requires_key && !status.mini)) {
    return <Workbench initialStatus={status} disconnect={disconnect} />
  }
  return (
    <div className="orb orb-login">
      <div className="orb-block">
        <h1>
          <OrbitIcon /> ORBIT 调度研究
        </h1>
        {busy && <p role="status">正在验证服务与项目…</p>}
        {error && (
          <p role="alert" className="orb-coral">
            {error}
          </p>
        )}
        {status?.mode === 'connected' && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void connect()
            }}
          >
            {window.isSecureContext ? (
              <>
                <label>
                  Mini 项目密钥
                  <input
                    ref={key}
                    type="password"
                    autoComplete="off"
                    required
                    disabled={busy}
                    spellCheck={false}
                  />
                </label>
                <p>仅在本页内存中使用。断开或离开页面后需重新输入。</p>
                <button disabled={busy} type="submit" className="orb-primary">
                  <KeyRound />
                  验证项目
                </button>
              </>
            ) : (
              <p>请从安全的回环入口访问。本页不会接收密钥。</p>
            )}
          </form>
        )}
        {!status && !busy && (
          <button type="button" onClick={disconnect}>
            <RefreshCw />
            重新连接
          </button>
        )}
        <a href="/">
          <ArrowLeft />
          调度实验室
        </a>
      </div>
    </div>
  )
}
