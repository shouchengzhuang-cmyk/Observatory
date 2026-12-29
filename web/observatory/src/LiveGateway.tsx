import { useEffect, useRef, useState } from 'react'
import {
  Maximize2,
  Minimize2,
  Activity,
  ArrowUpRight,
  Radio,
  Search,
  LoaderCircle,
  CircleAlert,
} from 'lucide-react'
import { useFeed, time, failure, type Connected, type Service } from './LiveData'
import { Empty, Fresh } from './LivePanels'
import { CpuConsole } from './CpuConsole'
import { TraceCompare } from './TraceCompare'
import Waterfall from './LiveWaterfall'
import './LiveWaterfall.css'
import './LiveTrace.css'

export type Trace = {
  runtime?: string
  gpu_admission?: {
    verified_at: string
    device_count: number
    occupied_device_count: number
    source: string
  } | null
  request_id: string
  started_at: string
  path: string
  streamed: boolean
  status_code: number | null
  outcome: string
  error_code: string | null
  duration_ms: number | null
  first_chunk_ms: number | null
  first_token_ms: number | null
  service_id: string | null
  replica_id: string | null
  logical_model_id: string | null
  model_variant_id: string | null
  vendor: string | null
  total_tokens: number | null
  events: { stage: string; elapsed_ms: number; detail: string | null }[]
}
type Mode = 'stream' | 'normal' | 'missing'
const probes: [Mode, string][] = [
  ['stream', '流式请求'],
  ['normal', '普通请求'],
  ['missing', '缺失模型'],
]
function isError(t: Trace) {
  return !!t.error_code || Number(t.status_code) >= 400 || t.outcome === 'client_disconnect'
}
const ms = (n: number | null) => (n == null ? '—' : n.toFixed(1) + ' ms')
const short = (id: string | null) => id?.slice(0, 8) ?? '—'

export function GatewayPanel({
  session,
  refresh,
  services,
  openService,
}: Connected & { services: Service[]; openService: (id: string) => void }) {
  const [reload, update] = useState(0),
    [selected, select] = useState(''),
    [mode, setMode] = useState<Mode | null>(null),
    [note, notify] = useState(''),
    [filter, setFilter] = useState(''),
    [query, search] = useState('')
  const scene = useRef<HTMLDivElement>(null)
  const [expanded, expand] = useState(false)
  useEffect(() => {
    const changed = () => expand(document.fullscreenElement === scene.current)
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])
  const [history, setHistory] = useState(false)
  const [pinned, pin] = useState<Trace | null>(null)
  const [since, setSince] = useState('')
  const [cursors, setCursors] = useState<string[]>([])
  const params = new URLSearchParams({ limit: '50' })
  if (history) {
    params.set('history', '1')
    if (since && Number.isFinite(Date.parse(since))) params.set('since', String(Date.parse(since)))
    if (filter) params.set(filter, '1')
    if (query.trim()) params.set('q', query.trim())
    if (cursors.length) params.set('before', cursors[cursors.length - 1])
  }
  const feed = useFeed<{
    items: Trace[]
    archive?: string
    dropped?: number
    next_cursor?: string
  }>(session, 'api/v1/observatory/gateway/traces?' + params, refresh + reload, mode ? 450 : 2500)
  useEffect(() => {
    if (feed.error && !feed.data) pin(null)
  }, [feed.error, feed.data])
  const rows = history && !feed.data?.archive ? [] : (feed.data?.items ?? [])
  const shown = history
    ? rows
    : rows.filter(
        (t) =>
          (!filter || (filter === 'errors' ? isError(t) : t.streamed)) &&
          [t.request_id, t.replica_id, t.error_code, t.path, t.service_id]
            .join(' ')
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      )
  const item = selected ? shown.find((t) => t.request_id === selected) : shown[0]
  const service = services.find((s) => s.id === item?.service_id)
  async function probe(scenario: Mode) {
    if (mode) return
    setHistory(false)
    setCursors([])
    setMode(scenario)
    notify('')
    search('')
    setFilter('')
    select('')
    try {
      const response = await session.post<{
        request_id: string | null
        status_code: number
      }>('observatory-demo/probe', { scenario })
      if (response.request_id) select(response.request_id)
      else notify('HTTP ' + response.status_code + ' · 未返回请求标识，无法关联记录')
    } catch (e) {
      notify(failure(e) + ' · 未自动重发，请先核对记录')
    } finally {
      setMode(null)
      update((n) => n + 1)
    }
  }
  return (
    <div className="ot-gateway" ref={scene}>
      <div className="ot-intro">
        <div>
          <h2>
            <Radio size={17} />
            推理请求追踪
          </h2>
          <small>
            当前项目 · {history ? '归档查询 · 每页 50 条' : '此 API 进程最近 50 条'} ·
            从鉴权通过开始，不采集请求正文
          </small>
        </div>
        <div className="ol-tools">
          {session.isolated && (
            <div className="ot-fake">
              <span title="固定请求使用本机推理替身">Fake 探测</span>
              {probes.map(([id, label]) => (
                <button key={id} disabled={!!mode} onClick={() => probe(id)} title="使用推理替身">
                  {mode === id && <LoaderCircle className="ot-spin" />}
                  {label}
                </button>
              ))}
            </div>
          )}
          {document.fullscreenEnabled && (
            <button
              onClick={async () => {
                try {
                  if (expanded) await document.exitFullscreen()
                  else await scene.current?.requestFullscreen()
                } catch {
                  notify('浏览器未允许全屏')
                }
              }}
            >
              {expanded ? <Minimize2 /> : <Maximize2 />}
              {expanded ? '退出全屏' : '全屏演示'}
            </button>
          )}
        </div>
      </div>
      {session.isolated && (
        <CpuConsole
          session={session}
          refresh={refresh}
          onRequest={(id) => {
            setHistory(false)
            setFilter('')
            search('')
            select(id)
            update((n) => n + 1)
          }}
        />
      )}
      {mode && <small className="ot-hint">Fake 探测中 · 首次使用会启动本机推理替身</small>}
      {note && <p role="status">{note}</p>}
      <div className="ot-grid">
        <section className="ol-panel ot-requests">
          <header>
            <div className="ot-switch">
              {[false, true].map((h) => (
                <button
                  key={Number(h)}
                  aria-pressed={history === h}
                  onClick={() => {
                    setHistory(h)
                    setCursors([])
                    select('')
                    search('')
                    setFilter('')
                  }}
                >
                  {h ? '历史归档' : '实时采样'}
                </button>
              ))}
            </div>
            <Fresh feed={feed} />
          </header>
          {history && (
            <div className="ot-history">
              <label>
                起始时间
                <input
                  aria-label="起始时间"
                  type="datetime-local"
                  value={since}
                  onChange={(e) => {
                    setSince(e.target.value)
                    setCursors([])
                    select('')
                  }}
                />
              </label>
              <div>
                <button
                  disabled={!cursors.length}
                  onClick={() => {
                    setCursors((c) => c.slice(0, -1))
                    select('')
                  }}
                >
                  上一页
                </button>
                第 {cursors.length + 1} 页
                <button
                  disabled={!feed.data?.next_cursor}
                  onClick={() => {
                    if (feed.data?.next_cursor) setCursors([...cursors, feed.data.next_cursor])
                    select('')
                  }}
                >
                  下一页
                </button>
              </div>
              {feed.data?.archive === 'disabled'
                ? '未启用归档，实时采样仍可用'
                : feed.data?.archive === 'degraded'
                  ? '归档降级，记录可能缺失'
                  : feed.data?.archive === 'online'
                    ? '已连接 · 按请求开始时间倒序'
                    : feed.data
                      ? '此版本未提供归档'
                      : '正在查询'}
              {!!feed.data?.dropped && <p>本进程丢弃 {feed.data.dropped} 次写入</p>}
            </div>
          )}
          <div className="ot-filter">
            <label>
              <Search size={14} />
              <input
                aria-label="搜索请求"
                maxLength={100}
                placeholder="请求 ID、节点副本或错误码"
                value={query}
                onChange={(e) => {
                  setCursors([])
                  search(e.target.value)
                  select('')
                }}
              />
            </label>
            <select
              aria-label="请求范围"
              value={filter}
              onChange={(e) => {
                setCursors([])
                setFilter(e.target.value)
                select('')
              }}
            >
              <option value="">全部</option>
              <option value="stream">流式</option>
              <option value="errors">异常</option>
            </select>
          </div>
          {!shown.length && (
            <Empty>
              {feed.error ||
                (!feed.data ? '读取中…' : rows.length ? '无匹配请求' : '尚未观测到请求')}
            </Empty>
          )}
          {shown.map((t) => (
            <button
              key={t.request_id}
              aria-pressed={item === t}
              className="ot-trace"
              data-bad={isError(t)}
              onClick={() => select(t.request_id)}
            >
              <span>
                <code>{short(t.request_id)}</code>
                <small>
                  {t.runtime === 'real_cpu' ? 'CPU' : t.runtime === 'fake' ? 'Fake' : ''}
                </small>
                　{t.streamed ? 'SSE' : 'JSON'}
                <b>
                  {t.outcome === 'pending'
                    ? history
                      ? '未收尾'
                      : '传输中'
                    : (t.status_code ?? t.outcome)}
                </b>
              </span>
              <span>
                <time>
                  {history ? new Date(t.started_at).toLocaleDateString() + ' ' : ''}
                  {time(t.started_at)}
                </time>
                <small>{t.error_code ?? ms(t.duration_ms)}</small>
              </span>
            </button>
          ))}
        </section>
        {item ? (
          <section className="ol-panel ot-detail" key={item.request_id}>
            <header>
              <h2>
                <Activity size={16} />
                {item.path}
              </h2>
              <code>{item.request_id}</code>
            </header>
            <div className="ot-switch ot-source">
              <span>
                {history ? '历史快照' : '实时采样'} ·{' '}
                {item.runtime === 'real_cpu'
                  ? 'Real CPU'
                  : item.runtime === 'fake'
                    ? 'Fake'
                    : '运行环境未标注'}
              </span>
              <button
                disabled={item.duration_ms === null}
                onClick={() => pin(pinned ? null : item)}
              >
                {pinned ? '取消对比' : '固定为对比基准'}
              </button>
              {pinned && <small>基准 {short(pinned.request_id)} · 选择另一条请求对比</small>}
            </div>
            {pinned && pinned.request_id !== item.request_id && (
              <TraceCompare a={pinned} b={item} />
            )}
            <div className="ot-facts">
              <div>
                请求结果
                <b>
                  {item.status_code ?? '—'} · {item.outcome}
                </b>
              </div>
              <div>
                服务
                {service ? (
                  <button onClick={() => openService(service.id)}>
                    {service.name}
                    <ArrowUpRight size={13} />
                  </button>
                ) : (
                  <b>{short(item.service_id)}</b>
                )}
              </div>
              <div>
                副本
                <b title={item.replica_id ?? ''}>{short(item.replica_id)}</b>
              </div>
              <div>
                Tokens<b>{item.total_tokens ?? '—'}</b>
              </div>
            </div>
            {item.gpu_admission?.source === 'docker_cuda_vllm' &&
            (!item.vendor || item.vendor === 'nvidia') &&
            item.runtime !== 'fake' &&
            item.runtime !== 'real_cpu' &&
            Number.isSafeInteger(item.gpu_admission.device_count) &&
            item.gpu_admission.device_count > 0 &&
            item.gpu_admission.device_count === item.gpu_admission.occupied_device_count &&
            Number.isFinite(Date.parse(item.gpu_admission.verified_at)) ? (
              <p className="ot-notes">
                CUDA 启动核验 · vLLM 占用 {item.gpu_admission.occupied_device_count}/
                {item.gpu_admission.device_count} 卡 · {time(item.gpu_admission.verified_at)} ·
                不代表单请求用量
              </p>
            ) : (
              item.vendor &&
              item.runtime !== 'fake' &&
              item.runtime !== 'real_cpu' && <p>无硬件绑定证据</p>
            )}
            {item.error_code && (
              <p className="ot-error">
                <CircleAlert size={15} />
                {item.error_code} · 仅显示已发生的阶段
              </p>
            )}
            <Waterfall events={item.events} duration={item.duration_ms} />
            <div className="ot-notes">
              {item.events
                .filter((e) => ['release', 'usage', 'fallback'].includes(e.stage))
                .map((e, i) => (
                  <span key={i}>
                    {e.stage === 'release' ? '释放' : e.stage === 'usage' ? '用量' : '回退'} ·{' '}
                    {e.detail ?? '—'}
                  </span>
                ))}
            </div>
            <small>
              横条表示相邻观测点的时间差。首包为第一个数据块，首 Token 取首个非空文本增量。普通 JSON
              不计算流式首 Token。
            </small>
          </section>
        ) : (
          <Empty>
            {selected
              ? '当前列表没有该请求，等待新采样或选择其他记录'
              : '选择请求查看阶段耗时、路由与释放结果'}
          </Empty>
        )}
      </div>
    </div>
  )
}
