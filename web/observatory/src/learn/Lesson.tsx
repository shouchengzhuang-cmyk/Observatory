import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  X,
  GitFork,
  LockKeyhole,
  Braces,
  CircleHelp,
  ScanEye,
} from 'lucide-react'
import { glossary, references, type Key } from './library'
import { samples, currentGuide, type Evidence } from './lessons'
import type { Board, Guide, Step } from './guide'
import './lesson.css'

const home = (
  <a className="lc-home" href="./开始学习.html">
    <BookOpen />
    开始学习
  </a>
)

function Display({ board }: { board: Board }) {
  const { name, result, nodes, headers, rows, focus, formula, note } = board
  return (
    <section className="lc-board" aria-label={name}>
      <div className="lc-board-title">
        <b>
          {name}
          {nodes && glossary[name] && ' · ' + glossary[name][0]}
        </b>
        <strong>{result}</strong>
      </div>
      {nodes && (
        <div className="lc-racks">
          {nodes.map((n) => (
            <div className="lc-rack" key={n.name}>
              <b>{n.name}</b>
              <div
                className="lc-slots"
                style={{
                  gridTemplateColumns: 'repeat(' + Math.min(n.slots.length, 8) + ',minmax(0,1fr))',
                }}
              >
                {n.slots.map((s, i) => (
                  <span key={i} data-free={s === null} data-job={s}>
                    {s ?? '空'}
                  </span>
                ))}
              </div>
              <span>余 {n.slots.filter((s) => s === null).length} 卡</span>
            </div>
          ))}
        </div>
      )}
      {note && <p className="lc-note">{note}</p>}
      {formula && <div className="lc-formula">{formula}</div>}
      {headers && !!rows?.length && (
        <div className="lc-scroll">
          <table aria-label={name + '记录'}>
            <thead>
              <tr>
                {headers.map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} data-win={row[0] === focus}>
                  <th scope="row">
                    {row[0] === focus && <span aria-label="选中">✓ </span>}
                    {row[0]}
                  </th>
                  {row.slice(1).map((v, j) => (
                    <td key={j}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function Source({ id, offline }: { id: Key; offline: boolean }) {
  const ref = references[id]
  const [copied, setCopied] = useState('')
  const path = ref.repo + '/' + ref.path
  const link = 'https://github.com/shouchengzhuang-cmyk/' + ref.repo + '/blob/' + ref.sha + '/'
  const citation =
    path + ' · ' + ref.fn + '\n' + ref.repo + '/' + ref.test + '\n' + ref.version + ' · ' + ref.sha
  const input = useRef<HTMLTextAreaElement>(null)
  async function copy() {
    try {
      await navigator.clipboard.writeText(citation)
      setCopied('已复制')
    } catch {
      input.current?.focus()
      input.current?.select()
      setCopied('请按 Ctrl+C 或长按复制')
    }
  }
  return (
    <div className="lc-source">
      <b>{ref.fn}</b>
      <span>
        {ref.repo} {ref.version} · {ref.sha.slice(0, 7)}
      </span>
      <textarea
        aria-label={ref.fn + ' 源码和测试路径'}
        rows={3}
        value={citation}
        readOnly
        ref={input}
        onFocus={(e) => e.target.select()}
      />
      <div className="lc-links">
        <button type="button" onClick={copy}>
          {copied === '已复制' ? <Check /> : <Copy />}复制定位
        </button>
        {offline && (
          <>
            <a target="_blank" rel="noreferrer" href={'./系统/' + path}>
              本地源码
            </a>
            <a target="_blank" rel="noreferrer" href={'./系统/' + ref.repo + '/' + ref.test}>
              本地测试
            </a>
          </>
        )}
        <a target="_blank" rel="noreferrer" href={link + ref.path + '#L' + ref.line}>
          GitHub 源码
          <ExternalLink />
        </a>
        <a target="_blank" rel="noreferrer" href={link + ref.test}>
          GitHub 测试
          <ExternalLink />
        </a>
        <span role="status">{copied}</span>
      </div>
    </div>
  )
}

function Terms({ terms }: { terms: string[] }) {
  const [selected, select] = useState('')
  const [all, setAll] = useState(false)
  const term = glossary[selected]
  return (
    <div className="lc-terms">
      <div className="lc-line">
        <strong>点词看解释</strong>
        {(all ? Object.keys(glossary) : terms).map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={k === selected}
            onClick={() => select(selected === k ? '' : k)}
          >
            {glossary[k][0]} · {k}
          </button>
        ))}
        <button
          type="button"
          aria-expanded={all}
          onClick={() => {
            setAll(!all)
            select('')
          }}
        >
          {all ? '只看相关' : '全部术语'}
        </button>
      </div>
      {term && (
        <article aria-live="polite">
          <div className="lc-line">
            <strong>
              {term[0]} · {term[1]}
            </strong>
            <button type="button" onClick={() => select('')} aria-label="关闭词条">
              <X />
            </button>
          </div>
          <p>{term[2]}</p>
          <dl>
            {['工程定义', '举个例子', '项目用途'].map((s, i) => (
              <div key={s}>
                <dt>{s}</dt>
                <dd>{term[i + 3]}</dd>
              </div>
            ))}
          </dl>
        </article>
      )}
    </div>
  )
}

const tabs = [
  { name: '讲解', icon: BookOpen },
  { name: '老师追问', icon: CircleHelp },
  { name: '源码与测试', icon: Braces },
  { name: '证据边界', icon: ScanEye },
]

function Reasoning({
  guide,
  step,
  offline,
  stop,
}: {
  guide: Guide
  step: Step
  offline: boolean
  stop: () => void
}) {
  const [panel, show] = useState(0)
  return (
    <section className="lc-reason" onClick={stop} aria-label="分层讲解">
      <div className="lc-tabs">
        {tabs.map(({ name, icon: Icon }, i) => (
          <button
            type="button"
            key={name}
            aria-controls="lc-content"
            aria-expanded={panel === i}
            onClick={() => show(panel === i ? -1 : i)}
          >
            <Icon />
            {name}
          </button>
        ))}
      </div>
      <div id="lc-content" hidden={panel === -1}>
        {panel === 0 && (
          <>
            <p>
              <b>规则推导</b>
              {step.rule}
            </p>
            <p>
              <b>假设示例</b>
              {step.example}
            </p>
          </>
        )}
        {panel === 1 && (
          <>
            <h3>{step.question}</h3>
            <details key={step.stamp + step.title}>
              <summary>先说一遍，再核对</summary>
              <p>{step.answer}</p>
            </details>
          </>
        )}
        {panel === 2 && (
          <>
            <p>
              按函数名定位，行号对应发行版。GitHub 链接需要联网。
              {offline ? '本地链接使用学习包中的系统目录。' : ''}
            </p>
            <div className="lc-sources">
              {step.refs.map((k) => (
                <Source key={k} id={k} offline={offline} />
              ))}
            </div>
          </>
        )}
        {panel === 3 && (
          <>
            <p>
              <b>能证明什么</b>
              {step.limit}
            </p>
            <p>
              <b>记录来源</b>
              {guide.evidence}
            </p>
          </>
        )}
      </div>
      <Terms key={step.terms.join('/')} terms={step.terms} />
    </section>
  )
}

function linkedSample(guides: Record<string, Guide>) {
  const key = location.hash.slice(1)
  return Object.hasOwn(guides, key) ? key : 'start'
}

function Player({
  source,
  offline = false,
  standalone = false,
  close,
}: {
  source?: Evidence
  offline?: boolean
  standalone?: boolean
  close: () => void
}) {
  const guides = useMemo<Record<string, Guide>>(() => {
    const all = samples(offline)
    return source ? { current: currentGuide(source), ...all } : all
  }, [source, offline])
  const [id, select] = useState(() =>
    source ? 'current' : standalone ? linkedSample(guides) : 'start',
  )
  const [alternate, setAlternate] = useState(false)
  const guide = (alternate && guides[id].other) || guides[id]
  const [index, setIndex] = useState(() => Math.max(0, guide.start ?? 0))
  const [project, show] = useState(false)
  const [reset, resetPanels] = useState(0)
  const [playing, play] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const last = guide.count - 1
  const step = useMemo(() => guide.step(index), [guide, index])
  const resetScroll = () => root.current?.scrollTo({ top: 0 })
  useEffect(() => {
    if (!root.current?.closest('dialog')) root.current?.focus({ preventScroll: true })
  }, [])
  function choose(key: string) {
    play(false)
    select(key)
    setAlternate(false)
    setIndex(Math.max(0, guides[key].start ?? 0))
    resetScroll()
  }
  // A dialog belongs to the professional screen. Only a dedicated lesson page owns its URL.
  const followLink = useEffectEvent(() => {
    const key = linkedSample(guides)
    if (key !== id) choose(key)
  })
  useEffect(() => {
    if (!standalone) return
    const navigate = () => followLink()
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [standalone])
  function seek(i: number) {
    play(false)
    setIndex(Math.max(0, Math.min(last, i)))
  }
  function toggle() {
    if (index === last) setIndex(0)
    play(!playing)
  }
  useEffect(() => {
    if (!playing) return
    if (index === last) {
      play(false)
      return
    }
    const timer = window.setTimeout(() => setIndex(index + 1), 4500)
    const stop = () => {
      if (document.hidden) play(false)
    }
    document.addEventListener('visibilitychange', stop)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', stop)
    }
  }, [playing, last, index])

  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
      return
    }
    if ((e.target as HTMLElement).closest('input,textarea,select,summary')) return
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      seek(index + (e.key === 'ArrowRight' ? 1 : -1))
    }
    if (e.code === 'Space' && !(e.target as HTMLElement).closest('button,a')) {
      e.preventDefault()
      if (last > 0) toggle()
    }
  }
  return (
    <div
      ref={root}
      className={'lucid' + (project ? ' lc-project' : '')}
      onKeyDown={keys}
      tabIndex={-1}
    >
      <header className="lc-top">
        <div>
          <div className="lc-brand">
            <span aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            Observatory
          </div>
          <strong>教学模式</strong>
          <span className="lc-read">
            <LockKeyhole />
            只读回放
          </span>
          <div className="lc-grow" />
          {offline && home}
          <button type="button" aria-pressed={project} onClick={() => show(!project)}>
            {project ? <Minimize /> : <Maximize />}
            {project ? '退出投影' : '投影模式'}
          </button>
          <button type="button" onClick={close}>
            <X />
            关闭教学
          </button>
        </div>
      </header>
      <div className="lc-shell">
        <nav className="lc-nav" aria-label="教学案例">
          {Object.entries(guides).map(([k, row], i) => (
            <button
              type="button"
              key={k}
              aria-pressed={id === k}
              onClick={() => {
                choose(k)
                if (standalone) location.hash = k
              }}
            >
              <span>
                {k === 'current' ? <LockKeyhole /> : String(i + (source ? 0 : 1)).padStart(2, '0')}
              </span>
              {k === 'current' ? '当前快照' : row.name}
            </button>
          ))}
        </nav>
        <div className="lc-controls" aria-label="播放控制">
          <div className="lc-counter" role="status">
            第 <b>{index + 1}</b> / {guide.count} 步
          </div>
          <input
            type="range"
            aria-label="步骤游标"
            min={1}
            max={guide.count}
            value={index + 1}
            disabled={!last}
            onChange={(e) => seek(e.target.valueAsNumber - 1)}
          />
          <button
            type="button"
            onClick={() => {
              seek(0)
              resetPanels(reset + 1)
              resetScroll()
            }}
          >
            <RotateCcw />
            回到起点
          </button>
          {guide.jump !== undefined && (
            <button type="button" className="lc-jump" onClick={() => seek(guide.jump!)}>
              <GitFork />
              {guide.jumpName ?? '首次分歧'}
            </button>
          )}
          <button type="button" disabled={!index} onClick={() => seek(index - 1)}>
            <ArrowLeft />
            上一步
          </button>
          <button type="button" disabled={!last} onClick={toggle} aria-pressed={playing}>
            {playing ? <Pause /> : <Play />}
            {playing ? '暂停' : index === last && last > 0 ? '重新播放' : '播放'}
          </button>
          <button
            type="button"
            className="lc-next"
            disabled={index === last}
            onClick={() => seek(index + 1)}
          >
            下一步
            <ArrowRight />
          </button>
        </div>
        <main>
          <div className="lc-strap">
            {id === 'current' ? '进入时快照 · 不自动刷新' : '离线样本'}
            {id === 'orbit' || id === 'control' ? ' · technical' : ''} · {guide.origin}
            {guides[id].other && (
              <button
                type="button"
                onClick={() => {
                  seek(0)
                  setAlternate(!alternate)
                }}
              >
                切换至 {alternate ? guides[id].policy : guides[id].other?.policy}
              </button>
            )}
            <span className="lc-stamp">{step.stamp}</span>
          </div>
          <div aria-live={playing ? 'off' : 'polite'} aria-atomic="true">
            <h1>{step.title}</h1>
            <p className="lc-detail">{step.detail}</p>
          </div>
          <div className="lc-fact">
            <strong>{step.basis}</strong>
            {step.boards.some((b) => b.nodes) && <span>每格代表一张模拟卡，空闲标「空」</span>}
          </div>
          <div className="lc-boards">
            {step.boards.map((board, i) => (
              <Display key={i} board={board} />
            ))}
          </div>
          <Reasoning
            key={id + reset}
            guide={guide}
            step={step}
            offline={offline}
            stop={() => play(false)}
          />
          <footer>
            <span>← → 逐条看 · 正文区按空格播放或暂停 · Esc 退出</span>
            <span>只读已记录内容，未接入硬件测量</span>
          </footer>
        </main>
      </div>
    </div>
  )
}

export function TeachingPage({ offline = false }: { offline?: boolean }) {
  const [open, setOpen] = useState(true)
  return open ? (
    <Player offline={offline} standalone close={() => setOpen(false)} />
  ) : (
    <main className="lucid lc-exit">
      <h1>已关闭教学</h1>
      <p>本次仅回看记录，没有提交任务或修改策略。</p>
      <div className="lc-line">
        <button className="lc-next" type="button" onClick={() => setOpen(true)}>
          重新打开教学
        </button>
        {offline
          ? home
          : location.protocol !== 'file:' && <a href={location.pathname}>打开专业工作台</a>}
      </div>
    </main>
  )
}

export default function Lesson({ source, close }: { source?: Evidence; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  // Close before React detaches the dialog, so the browser restores launcher focus.
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog aria-label="教学模式" className="lc-dialog" ref={dialog} onCancel={close}>
      <Player source={source} close={close} />
    </dialog>
  )
}
