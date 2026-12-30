import { lazy, Suspense } from 'react'
import Research from './Research'
import { useEffectEvent, useEffect, useRef, useState, useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  Download,
  FileUp,
  History,
  Layers,
  LoaderCircle,
  Network,
  Orbit as OrbitIcon,
  RefreshCw,
  Save,
  SlidersHorizontal,
  X,
  FlaskConical,
  Box,
} from 'lucide-react'
import { compare, experimentTime, names, num, policies, preset } from './model'
import type { Run, Scenario, Policy, Summary } from './types'
import { Workspace } from './Views'
import Editor from './Editor'
import Live from './Live'
import Teach from './learn/Teach'
import { api as orbitApi, type Status } from './orbit/model'
import './style.css'

type RecordItem = {
  name: string
  input: Scenario
  date: string
  digest: string
  stats: Record<Policy, Summary>
  engine: string
}
const storage = 'observatory.lab.v1'
function item(run: Run, name: string): RecordItem {
  const { binpack, spread, fit } = run.results
  return {
    input: run.input,
    name,
    date: new Date().toISOString(),
    digest: run.input_digest,
    engine: run.engine,
    stats: {
      binpack: binpack.summary,
      spread: spread.summary,
      fit: fit.summary,
    },
  }
}
function historyList(): RecordItem[] {
  try {
    const list = JSON.parse(localStorage.getItem(storage) ?? '[]')
    return Array.isArray(list)
      ? list
          .filter(
            (x) =>
              typeof x?.name === 'string' &&
              typeof x?.digest === 'string' &&
              x.input &&
              policies.every(
                (k) => typeof x.stats?.[k]?.average_queue_latency_seconds === 'number',
              ),
          )
          .slice(0, 30)
      : []
  } catch {
    return []
  }
}
function download(r: Run, name: string) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify({ ...r, name })], { type: 'application/json' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = 'Observatory-' + r.input_digest.slice(0, 10) + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function OrbitLink() {
  const [enabled, show] = useState(false)
  useEffect(() => {
    const c = new AbortController()
    void orbitApi<Status>('/status', undefined, c.signal)
      .then((s) => show(s.mode === 'demo' || s.mode === 'connected'))
      .catch(() => {}) // Standalone Observatory has no ORBIT routes.
    return () => c.abort()
  }, [])
  return enabled ? (
    <button className="navlink" onClick={() => location.assign('/orbit')}>
      <OrbitIcon /> ORBIT 调度研究
    </button>
  ) : null
}
function App() {
  const [live, setLive] = useState(false)
  const [run, setRun] = useState<Run>()
  const [name, setName] = useState(names[0])
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [note, setNote] = useState('')
  const [pair, setPair] = useState<Policy[]>(['binpack', 'spread'])
  const [loop, setLoop] = useState(!matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [job, setJob] = useState(1),
    [t, setT] = useState(0),
    [speed, setSpeed] = useState(1),
    [playing, play] = useState(false)
  const [modal, show] = useState<'' | 'editor' | 'library' | 'save' | 'help' | 'research'>('')
  const [library, setLibrary] = useState(historyList),
    [recent, setRecent] = useState<RecordItem[]>([])
  const [against, setAgainst] = useState<RecordItem>()
  const [draft, setDraft] = useState('')
  const [retry, setRetry] = useState<{ s: Scenario; name: string }>()
  const current = useRef<AbortController | null>(null),
    file = useRef<HTMLInputElement>(null),
    dialog = useRef<HTMLDialogElement>(null)
  const { end, times } = useMemo(
    () => (run ? experimentTime(run, pair) : { end: 0, times: [0] }),
    [run, pair],
  )
  const seek = (x: number, id?: number) => {
    play(false)
    setT(Math.max(0, Math.min(x, end)))
    if (id) setJob(id)
  }
  const step = (d: number) =>
    seek(d > 0 ? (times.find((x) => x > t) ?? end) : (times.findLast((x) => x < t) ?? 0))
  function toggle() {
    if (!end) return
    if (t >= end) setT(0)
    play((x) => !x)
  }
  async function execute(s: Scenario, title: string, trace = true, expected?: Run, auto = false) {
    current.current?.abort()
    const c = new AbortController()
    current.current = c
    show('')
    play(false)
    setBusy(true)
    setError('')
    setNote('')
    setRetry({ s, name: title })
    const timer = setTimeout(() => c.abort(), 15000)
    try {
      const data = await compare(s, c.signal, trace)
      if (current.current !== c) return
      const initial = experimentTime(data, pair)
      const start =
        auto && initial.end > 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches
      play(start)
      setT(start ? 0 : initial.time)
      setJob(initial.job)
      setRun(data)
      setName(title)
      const entry = item(data, title)
      setAgainst(undefined)
      setRecent((old) => [entry, ...old.filter((x) => x.digest !== entry.digest)].slice(0, 12))
      if (expected) {
        const same =
          expected.engine === data.engine &&
          expected.input_digest === data.input_digest &&
          policies.every(
            (k) =>
              JSON.stringify(expected.results?.[k]) ===
              JSON.stringify(
                expected.results?.[k] && !('blocking' in expected.results[k])
                  ? { ...data.results[k], blocking: undefined }
                  : data.results[k],
              ),
          )
        setNote(
          same
            ? '复现通过 · 输入、指标与轨迹一致'
            : '已重算 · 文件版本、摘要或结果有差异，当前展示本机结果',
        )
      }
    } catch (e) {
      if (current.current === c)
        setError(
          c.signal.aborted
            ? '请求超时，请检查本地服务'
            : e instanceof TypeError
              ? '无法连接本地实验服务，请检查启动状态'
              : (e as Error).message,
        )
    } finally {
      clearTimeout(timer)
      if (current.current === c) setBusy(false)
    }
  }
  useEffect(() => {
    void execute(preset(0), names[0], true, undefined, true)
    return () => current.current?.abort()
  }, [])
  useEffect(() => {
    if (note) {
      const timer = setTimeout(() => setNote(''), 4500)
      return () => clearTimeout(timer)
    }
  }, [note])
  useEffect(() => {
    if (modal) {
      play(false)
      dialog.current?.showModal()
    }
  }, [modal])
  useEffect(() => {
    if (!playing) return
    let last = performance.now(),
      id = 0,
      cursor = t,
      hold = 0
    function tick(now: number) {
      if (cursor >= end && loop) {
        if (!hold) hold = now
        if (now - hold > 950) {
          cursor = 0
          hold = 0
        }
      } else {
        const next = times.find((x) => x > cursor) ?? end
        cursor = Math.min(next, cursor + (Math.min(100, now - last) * speed) / 1000)
      }
      last = now
      setT(cursor)
      if (cursor >= end && !loop) play(false)
      else id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [playing, speed, end, loop, times])
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      handleKeys(e)
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  }, [])
  const handleKeys = useEffectEvent((e: KeyboardEvent) => {
    if (document.querySelector('dialog.lc-dialog[open]')) return
    if (!modal && !live && !busy && run && (e.ctrlKey || e.metaKey) && e.key === 'k') {
      e.preventDefault()
      show('research')
      return
    }
    if (
      modal ||
      live ||
      busy ||
      e.ctrlKey ||
      e.metaKey ||
      e.altKey ||
      (e.target as HTMLElement)?.closest('input,select,textarea,summary')
    )
      return
    if (e.code === 'Space' && (e.target as HTMLElement)?.closest('button:not(.play)')) return
    if (e.code === 'Space') {
      e.preventDefault()
      toggle()
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      step(e.key === 'ArrowLeft' ? -1 : 1)
    }
    if (e.key === 'e' && run) show('editor')
    if (e.key === '?') show('help')
  })
  function choose(p: Policy, i: number) {
    const next = [...pair]
    if (next.includes(p)) next[1 - i] = pair[i]
    next[i] = p
    setPair(next)
    play(false)
    if (run) setT(Math.min(t, experimentTime(run, next).end))
  }
  async function load(f: File) {
    try {
      if (f.size > 32 * 1024 * 1024) throw Error('导入文件超过 32 MiB')
      const r = JSON.parse(await f.text())
      if (
        r?.schema_version !== 'lab.v1' ||
        r.execution_mode !== 'simulation' ||
        !r.input?.cluster ||
        !Array.isArray(r.input?.jobs)
      )
        throw Error('请选择 Observatory lab.v1 仿真实验包')
      await execute(r.input, typeof r.name === 'string' ? r.name.slice(0, 40) : '导入实验', true, r)
    } catch (e) {
      setRetry(undefined)
      setError(e instanceof SyntaxError ? '文件不是有效的 JSON' : (e as Error).message)
    }
  }
  function save() {
    if (
      !run ||
      !draft.trim() ||
      names.includes(draft.trim()) ||
      library.some((x) => x.name === draft.trim())
    )
      return
    try {
      const next = [item(run, draft.trim()), ...library.filter((x) => x.name !== draft.trim())]
      if (next.length > 30) throw Error('场景库已满，请使用导出')
      localStorage.setItem(storage, JSON.stringify(next))
      setLibrary(next)
      setName(draft.trim())
      show('')
      setNote('已保存到本机场景库')
    } catch {
      show('')
      setRetry(undefined)
      setError('本地存储不可用或场景已满，请导出 JSON')
    }
  }
  if (live) return <Live onBack={() => setLive(false)} />
  const cluster = run?.input.cluster
  return (
    <div className={'lab ' + (playing ? 'running' : 'stopped')}>
      <header>
        <div className="brand">
          <img src="./mark.svg" width="31" alt="" />
          Observatory
        </div>
        <span className="navactive">
          <FlaskConical />
          调度实验室
        </span>
        <button
          className="navlink"
          onClick={() => {
            play(false)
            if (['8892', '18892'].includes(location.port) && location.hostname === '127.0.0.1')
              location.assign(`http://127.0.0.1:${Number(location.port) - 1}/observatory/`)
            else setLive(true)
          }}
        >
          <Network />
          控制平面
        </button>
        <OrbitLink />
        <div className="spacer" />
        <span className="source">
          <i />
          仿真 · Simulation
        </span>
        <button title="研究工具 · Ctrl K" disabled={!run || busy} onClick={() => show('research')}>
          <Activity />
          研究
        </button>
        <button title="使用说明" aria-label="使用说明" onClick={() => show('help')}>
          <BookOpen />
        </button>
        <button title="场景库与历史" onClick={() => show('library')}>
          <History />
          历史
        </button>
      </header>
      <div className="action">
        <label className="scenario" title={name}>
          <Layers />
          <span>{name}</span>
          <ChevronDown />
          <select
            aria-label="选择场景"
            value={name}
            disabled={busy}
            onChange={(e) => {
              const i = names.indexOf(e.target.value)
              if (i >= 0) void execute(preset(i), names[i])
              else show('library')
            }}
          >
            {!names.includes(name) && <option>{name}</option>}
            {names.map((n) => (
              <option key={n}>{n}</option>
            ))}
            <option value="library">打开场景库…</option>
          </select>
        </label>
        {cluster && (
          <span className="config">
            {cluster.worker_count} 节点 × {cluster.gpus_per_worker} GPU　/　
            {run.input.jobs.length} 任务
          </span>
        )}
        <div className="spacer" />
        <button
          className="minor"
          title="导入实验并重新计算"
          disabled={busy}
          onClick={() => file.current?.click()}
        >
          <FileUp />
          <span>导入</span>
        </button>
        <input
          ref={file}
          type="file"
          aria-label="导入实验文件"
          accept=".json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void load(f)
          }}
        />
        <button
          className="minor"
          title="导出实验"
          disabled={!run || busy}
          onClick={() => run && download(run, name)}
        >
          <Download />
          <span>导出</span>
        </button>
        <button
          className="minor"
          title="保存场景"
          disabled={!run || busy}
          onClick={() => {
            setDraft(names.includes(name) ? name + ' 副本' : name)
            show('save')
          }}
        >
          <Save />
          <span>保存</span>
        </button>
        <button className="outline" disabled={!run || busy} onClick={() => show('editor')}>
          <SlidersHorizontal />
          编辑场景
        </button>
        <button
          className="primary"
          disabled={!run || busy}
          onClick={() => run && execute(run.input, name)}
        >
          {busy ? <LoaderCircle className="spin" /> : <RefreshCw />}
          {busy ? '计算中' : '重新运行'}
        </button>
      </div>
      {error && (
        <div role="alert" className="alert">
          <AlertTriangle />
          {error}
          {run ? ' · 保留上次结果' : ''}
          {retry && (
            <>
              <button onClick={() => execute(retry.s, retry.name)}>重试</button>
              <button onClick={() => execute(retry.s, retry.name, false)}>仅计算汇总</button>
            </>
          )}
          <button aria-label="关闭提示" onClick={() => setError('')}>
            <X />
          </button>
        </div>
      )}
      {note && (
        <div role="status" className="toast">
          <Check />
          {note}
        </div>
      )}
      {run ? (
        <Workspace
          {...{
            run,
            pair,
            t,
            job,
            seek,
            choose,
            playing,
            loop,
            setLoop,
            toggle,
            step,
            speed,
            setSpeed,
          }}
        />
      ) : (
        <div className="blank">{busy ? '正在调用本地调度模拟器…' : '等待实验服务'}</div>
      )}
      <footer>
        <Activity /> {playing ? '正在回放' : run ? '本地计算完成' : '本地实验'}
        <span className="sep" /> {run?.input_digest.slice(0, 10)}
        <div className="spacer" />
        <i className="legend busykey" />
        运行
        <i className="legend idlekey" />
        空闲
        <i className="legend frag" />
        碎片
        <i className="legend waitkey" />
        等待
        <span className="sep" />
        卡位仅表示数量
      </footer>
      {modal === 'editor' && run && (
        <Editor
          initial={run.input}
          onClose={() => show('')}
          onRun={(s) => execute(s, '自定义实验')}
        />
      )}
      {modal === 'research' && run && (
        <Research
          run={run}
          history={[...recent, ...library]}
          close={() => show('')}
          apply={execute}
        />
      )}
      {modal && modal !== 'research' && modal !== 'editor' && (
        <dialog ref={dialog} onCancel={() => show('')} className="popup">
          <div className="row">
            <h3>
              {modal === 'save'
                ? '保存到场景库'
                : modal === 'library'
                  ? '场景库与运行历史'
                  : '调度实验室指南'}
            </h3>
            <span className="spacer" />
            <button aria-label="关闭" onClick={() => show('')}>
              <X />
            </button>
          </div>
          {modal === 'save' ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                save()
              }}
            >
              <input
                autoFocus
                aria-label="场景名称"
                value={draft}
                maxLength={40}
                onChange={(e) => setDraft(e.target.value)}
              />
              <button
                className="primary"
                disabled={
                  !draft.trim() ||
                  names.includes(draft.trim()) ||
                  library.some((x) => x.name === draft.trim())
                }
              >
                保存场景
              </button>
              <p>仅保存在此浏览器，最多 30 个。重名请改名，跨设备请导出。</p>
            </form>
          ) : modal === 'library' ? (
            <>
              <p>
                点击场景重新计算。三列为 Binpack / Spread / Fit
                的平均等待秒数。选择对比可查看当前结果相对历史的变化。
              </p>
              {against && run && (
                <div className="history-diff">
                  <strong>
                    当前 − {against.name} · {against.digest.slice(0, 7)}
                  </strong>
                  <div className="table">
                    <div>
                      <b>变化量</b>
                      <b>Binpack</b>
                      <b>Spread</b>
                      <b>Fit</b>
                    </div>
                    {(
                      [
                        ['等待 s', 'average_queue_latency_seconds'],
                        ['碎片卡秒', 'fragmented_gpu_seconds'],
                        ['工期 s', 'makespan_seconds'],
                        ['利用率 pp', 'utilization_percent'],
                      ] as const
                    ).map(([label, key]) => (
                      <div key={key}>
                        <span>{label}</span>
                        {policies.map((p) => {
                          const delta = run.results[p].summary[key] - against.stats[p][key]
                          return (
                            <span key={p}>
                              {delta > 0 ? '+' : ''}
                              {num(delta)}
                            </span>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {[
                [library, '本机收藏'],
                [recent, '本次运行'],
              ].map(([items, title]) => (
                <section key={String(title)}>
                  <h4>{String(title)}</h4>
                  {!(items as RecordItem[]).length && <p>暂无场景</p>}
                  {(items as RecordItem[]).map((x) => (
                    <div key={x.digest + x.name} className="row">
                      <button className="entry" onClick={() => execute(x.input, x.name)}>
                        <Box />
                        {x.name}
                        <small>{x.digest.slice(0, 7)}</small>
                        <span className="spacer" />
                        {policies
                          .map((p) => num(x.stats[p].average_queue_latency_seconds))
                          .join(' / ')}{' '}
                        s
                      </button>
                      <button
                        disabled={!run || x.digest === run.input_digest || x.engine !== run.engine}
                        onClick={() => setAgainst(x)}
                      >
                        对比
                      </button>
                    </div>
                  ))}
                </section>
              ))}
            </>
          ) : (
            <>
              {run && pair.every(p => run.results[p].trace_available && run.results[p].events.length) ? (
                <Teach className="primary" source={{ mode: 'lab', run, pair, time: t, job }} />
              ) : (
                <>
                  <Teach className="primary" />
                  <p>当前没有完整的双侧轨迹，教学模式将打开离线样本。</p>
                </>
              )}
              <p>
                选择预设或编辑任务。左右使用完全相同的输入。点击策略名称可切换
                Fit。打开时自动循环演绎
                A，减少动态效果模式保持静止。手动重算后定位第一次等待或最后一个任务到达时刻。
              </p>
              <p>
                点击卡槽或甘特条检查任务；时间游标展示该时刻全部事件处理完毕的状态。甘特图及统计涵盖整次运行，检查器显示最近一次尝试。首次分歧依据放置节点或动作，可能早于出现等待的时刻。
              </p>
              <p>
                空格 播放 / 暂停　← → 上一 / 下一事件时刻　E 编辑　Ctrl K
                研究工具　点击倍数缩放甘特图
                <br />
                同一时刻完成先于到达，再按优先级、到达时间和编号择优。圆环代表所选任务，实线表示运行节点，虚线表示排队，进度条是执行时间占比。节点
                N01 对应引擎编号 0，槽位只示意数量。
              </p>
              <p>Observatory 0.5.0 · Mini AI Cloud · 本机离散事件仿真</p>
            </>
          )}
        </dialog>
      )}
    </div>
  )
}
const Storm = lazy(() => import('./storm/Storm'))
const Orbit = lazy(() => import('./orbit/Orbit'))
const TeachingPage = lazy(() => import('./learn/Lesson').then(m => ({ default: m.TeachingPage })))
const control = document.querySelector('meta[name="observatory-mode"][content="control"]')
createRoot(document.getElementById('root')!).render(
  new URLSearchParams(location.search).get('learn') === '1' ? (
    <Suspense fallback={<p role="status">正在打开教学模式…</p>}>
      <TeachingPage />
    </Suspense>
  ) : !control && location.pathname === '/orbit' ? (
    <Suspense fallback={<p role="status">正在读取 ORBIT 工作台…</p>}>
      <Orbit />
    </Suspense>
  ) : !control && location.pathname === '/storm' ? (
    <Suspense fallback={<p role="status">正在加载 STORM…</p>}>
      <Storm />
    </Suspense>
  ) : control ? (
    <Live
      onBack={() => {
        if (document.querySelector('meta[name="observatory-demo"]'))
          location.assign(
            location.port === '18891' ? 'http://127.0.0.1:18892/' : 'http://127.0.0.1:8892/',
          )
      }}
    />
  ) : (
    <App />
  ),
)
