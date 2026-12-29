import { useState } from 'react'
import { Activity, ArrowUpRight, Radio, Search, LoaderCircle, CircleAlert } from 'lucide-react'
import { useFeed, time, failure, type Connected, type Service } from './LiveData'
import { Empty, Fresh } from './LivePanels'
import Waterfall from './LiveWaterfall'
import './LiveWaterfall.css'
import './LiveTrace.css'

type Trace = {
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
  const feed = useFeed<{ items: Trace[] }>(
    session,
    'api/v1/observatory/gateway/traces?limit=50',
    refresh + reload,
    mode ? 450 : 2500,
  )
  const rows = feed.data?.items ?? []
  const shown = rows.filter(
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
    setMode(scenario)
    notify('')
    search('')
    setFilter('')
    select('')
    try {
      const response = await session.post<{ request_id: string | null; status_code: number }>(
        'observatory-demo/probe',
        { scenario },
      )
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
    <div className="ot-gateway">
      <div className="ot-intro">
        <div>
          <h2>
            <Radio size={17} />
            推理请求追踪
          </h2>
          <small>当前项目 · 此 API 进程最近 50 条 · 从鉴权通过开始，不采集请求正文</small>
        </div>
        {session.isolated && (
          <div className="ol-tools">
            {probes.map(([id, label]) => (
              <button
                key={id}
                disabled={!!mode}
                onClick={() => probe(id)}
                className={id === 'stream' ? 'ol-accent' : ''}
              >
                {mode === id && <LoaderCircle className="ot-spin" />}
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {session.isolated && (
        <small className="ot-hint">
          {mode
            ? '请求处理中，首次需要启动本机 CPU 推理副本…'
            : '本机 Fake 推理 · 首次成功路径会启动独立 CPU 服务节点。计时包含本机推理替身的延迟。'}
        </small>
      )}
      {note && <p role="status">{note}</p>}
      <div className="ot-grid">
        <section className="ol-panel ot-requests">
          <header>
            <h2>请求记录 · {shown.length}</h2>
            <Fresh feed={feed} />
          </header>
          <div className="ot-filter">
            <label>
              <Search size={14} />
              <input
                aria-label="搜索请求"
                placeholder="请求 ID、节点副本或错误码"
                value={query}
                onChange={(e) => {
                  search(e.target.value)
                  select('')
                }}
              />
            </label>
            <select
              aria-label="请求范围"
              value={filter}
              onChange={(e) => {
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
                <code>{short(t.request_id)}</code>　{t.streamed ? 'SSE' : 'JSON'}
                <b>{t.outcome === 'pending' ? '传输中' : (t.status_code ?? t.outcome)}</b>
              </span>
              <span>
                <time>{time(t.started_at)}</time>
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
                副本<b title={item.replica_id ?? ''}>{short(item.replica_id)}</b>
              </div>
              <div>
                Tokens<b>{item.total_tokens ?? '—'}</b>
              </div>
            </div>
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
