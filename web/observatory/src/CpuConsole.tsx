import { useEffect, useRef, useState } from 'react'
import { Cpu, Square, Send, RotateCw } from 'lucide-react'
import { failure, ReadError, useFeed, type Connected } from './LiveData'
import './CpuConsole.css'

type State = 'disabled' | 'stopped' | 'starting' | 'failed' | 'ready'
type Runtime = { enabled: boolean; state: State; engine: string; label: string; max_tokens: number }
const states = {
  disabled: '未启用',
  stopped: '已停止',
  starting: '启动中',
  failed: '服务异常',
  ready: '已就绪',
}

async function readOutput(response: Response, stream: boolean, append: (text: string) => void) {
  if (!response.ok) throw new ReadError(response.status)
  let tokens: number | undefined
  let limited = false
  if (!stream) {
    const body = await response.json()
    const message = body.choices?.[0]?.message?.content
    if (typeof message !== 'string') throw Error()
    append(message)
    return {
      tokens: body.usage?.completion_tokens,
      limited: body.choices[0].finish_reason === 'length',
    }
  }
  if (!response.body) throw Error()
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = '',
    done = false
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      buffer += chunk.value
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (payload === '[DONE]') {
          done = true
          continue
        }
        const body = JSON.parse(payload)
        if (body.error) throw Error()
        if (Number.isInteger(body.usage?.completion_tokens)) tokens = body.usage.completion_tokens
        if (body.choices?.[0]?.finish_reason === 'length') limited = true
        const delta = body.choices?.[0]?.delta?.content
        if (typeof delta === 'string') append(delta)
      }
    }
    if (!done) throw Error()
    return { tokens, limited }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export function CpuConsole({
  session,
  refresh,
  onRequest,
}: Connected & { onRequest: (id: string) => void }) {
  const [revision, bump] = useState(0)
  const feed = useFeed<Runtime>(session, 'observatory-demo/cpu', refresh + revision, 3500)
  const [prompt, type] = useState(''),
    [stream, toggle] = useState(true),
    [max, setMax] = useState(64)
  const [output, write] = useState(''),
    [busy, setBusy] = useState(''),
    [note, tell] = useState(''),
    [request, setId] = useState('')
  const running = useRef<AbortController | null>(null)
  useEffect(() => () => running.current?.abort(), [])
  const runtime = feed.data
  if (!runtime) return feed.error ? <small>CPU 控制接口不可用 · {feed.error}</small> : null
  if (!runtime.enabled)
    return <small className="ot-hint">当前仅启用 Fake · 通过 Start-CPU.cmd 开启本地真实推理</small>
  const controlsLocked = !!busy || runtime.state === 'starting' || !!feed.error
  const effectiveMax = Math.min(max, runtime.max_tokens)
  const ready = runtime.state === 'ready' && !feed.error
  async function change(action: 'start' | 'stop' | 'restart') {
    if (busy) return
    setBusy(action)
    tell(action === 'stop' ? '正在停止模型…' : '正在加载本地模型…')
    try {
      const result = await session.post<Runtime>('observatory-demo/cpu', { action })
      tell('')
      if (result.state === 'failed') tell('模型启动失败 · 请核对本地模型和运行程序')
    } catch (e) {
      tell(failure(e))
    } finally {
      setBusy('')
      bump((x) => x + 1)
    }
  }
  async function send() {
    if (running.current || !ready || busy || !prompt.trim()) return
    const controller = new AbortController()
    running.current = controller
    setBusy('generate')
    write('')
    tell(stream ? '等待首包' : '等待完整响应')
    setId('')
    let id = ''
    try {
      const response = await session.generate(
        prompt.trim(),
        stream,
        effectiveMax,
        controller.signal,
      )
      id = response.headers.get('x-observatory-request-id') ?? ''
      setId(id)
      onRequest(id)
      tell(stream ? '生成中' : '正在解析')
      const result = await readOutput(response, stream, (chunk) => write((s) => s + chunk))
      tell(
        '生成结束' +
          (Number.isInteger(result.tokens) ? ' · ' + result.tokens + ' tokens' : '') +
          (result.limited ? ' · 已达上限' : ''),
      )
    } catch (e) {
      tell(
        controller.signal.aborted
          ? stream
            ? '已取消 · 请核对释放事件'
            : '已停止等待 · 网关可能仍在处理'
          : e instanceof ReadError
            ? failure(e)
            : '传输中断或超时 · 不会自动重发',
      )
    } finally {
      running.current = null
      setBusy('')
      bump((x) => x + 1)
      if (id) onRequest(id)
    }
  }
  return (
    <section className="ocpu">
      <header>
        <Cpu />
        <b>Real CPU</b>
        <span>
          {runtime.label} · {runtime.engine}
        </span>
        <strong data-ready={ready}>{feed.error ?? states[runtime.state]}</strong>
        <button disabled={controlsLocked} onClick={() => change(ready ? 'stop' : 'start')}>
          {runtime.state === 'ready' ? '停止模型' : '启动模型'}
        </button>
        <button disabled={controlsLocked} onClick={() => change('restart')}>
          <RotateCw />
          重启
        </button>
      </header>
      <div className="ocpu-body">
        <div>
          <textarea
            maxLength={300}
            rows={3}
            aria-label="本机推理输入"
            placeholder="输入中文问题，Ctrl + Enter 发送"
            value={prompt}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => {
              if (e.ctrlKey && e.key === 'Enter') void send()
            }}
          />
          <footer>
            <select
              aria-label="输出方式"
              disabled={!!busy}
              value={stream ? 'sse' : 'json'}
              onChange={(e) => toggle(e.target.value === 'sse')}
            >
              <option value="sse">流式 SSE</option>
              <option value="json">普通 JSON</option>
            </select>
            <select
              aria-label="生成上限"
              value={effectiveMax}
              disabled={!!busy}
              onChange={(e) => setMax(Number(e.target.value))}
            >
              {[32, 64, 128]
                .filter((n) => n <= runtime.max_tokens)
                .map((n) => (
                  <option value={n} key={n}>
                    {n} tokens
                  </option>
                ))}
            </select>
            <small>{prompt.length}/300</small>
            {busy === 'generate' ? (
              <button onClick={() => running.current?.abort()}>
                <Square />
                {stream ? '取消生成' : '停止等待'}
              </button>
            ) : (
              <button
                className="ol-accent"
                disabled={!ready || !!busy || !prompt.trim()}
                onClick={send}
              >
                <Send />
                发送
              </button>
            )}
          </footer>
        </div>
        <div className="ocpu-result">
          <footer>
            <b>本机输出</b>
            <small role="status">{note}</small>
            {request && (
              <button onClick={() => onRequest(request)}>定位 {request.slice(0, 8)}</button>
            )}
          </footer>
          <div tabIndex={0}>
            {output || (
              <small>
                {ready ? '输入和输出仅在当前页面展示，追踪不保存正文。' : '等待本地模型服务就绪'}
              </small>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
