import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, History, Pause, Play, X } from 'lucide-react'
import { capacityOnly, DeviceTrend, toPoint, type DeviceSample } from './DeviceHistory'
import { dateTime, failure, instant, ReadError, statusText, time, type Session } from './LiveData'

type Source = {
  session: Session
  worker: string
  deviceKey: string
  device: DeviceSample
}
type RecordRow = { seq: number; observed_at: string; device: DeviceSample }
type HistoryPage = {
  worker_id: string
  device_key: string
  storage: 'disabled' | 'local' | 'unavailable'
  items: RecordRow[]
  next_before: number | null
}

function validatePage(
  data: HistoryPage,
  worker: string,
  key: string,
  vendor: string,
  kind: string,
  model: string,
  before: number | null,
) {
  if (
    data.worker_id !== worker ||
    data.device_key !== key ||
    !['local', 'disabled', 'unavailable'].includes(data.storage) ||
    !Array.isArray(data.items) ||
    data.items.length > 60
  )
    return false
  let previous = 0
  for (const row of data.items) {
    const d = row?.device
    if (
      !d ||
      !Number.isSafeInteger(row.seq) ||
      row.seq <= previous ||
      (before !== null && row.seq >= before) ||
      typeof row.observed_at !== 'string' ||
      !Number.isFinite(instant(row.observed_at).getTime()) ||
      (d.device_key != null && d.device_key !== key) ||
      d.vendor !== vendor ||
      d.accelerator_kind !== kind ||
      d.fake !== false ||
      capacityOnly(d) ||
      d.model !== model ||
      typeof d.health !== 'string' ||
      typeof d.reserved !== 'boolean' ||
      (d.task_id != null && typeof d.task_id !== 'string') ||
      typeof d.last_seen_at !== 'string' ||
      !Number.isFinite(instant(d.last_seen_at).getTime()) ||
      !Number.isFinite(d.memory_total_mb) ||
      d.memory_total_mb <= 0 ||
      (d.memory_free_mb !== null &&
        (!Number.isFinite(d.memory_free_mb) ||
          d.memory_free_mb < 0 ||
          d.memory_free_mb > d.memory_total_mb)) ||
      (d.telemetry && typeof d.telemetry.sampled_at !== 'string')
    )
      return false
    previous = row.seq
  }
  return (
    data.next_before === null || (data.next_before === data.items[0]?.seq && data.items.length > 0)
  )
}

export function DeviceArchive(props: Source) {
  const [open, setOpen] = useState(false)
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(props.deviceKey)) return null
  return (
    <>
      <button
        className="odha-open"
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <History size={15} />
        历史回放
      </button>
      {open && <ArchiveDialog {...props} close={() => setOpen(false)} />}
    </>
  )
}

function ArchiveDialog({
  session,
  worker,
  deviceKey,
  device,
  close,
}: Source & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState<{ before: number | null }>({ before: null })
  const [page, setPage] = useState<HistoryPage>()
  const [message, setMessage] = useState('')
  const { vendor, accelerator_kind: kind, model } = device
  const [denied, setDenied] = useState(false)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const suffix = query.before === null ? '' : '&before=' + query.before
    const path =
      'api/v1/observatory/workers/' +
      encodeURIComponent(worker) +
      '/devices/' +
      encodeURIComponent(deviceKey) +
      '/history?limit=60' +
      suffix
    session
      .get<HistoryPage>(path, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        if (!validatePage(data, worker, deviceKey, vendor, kind, model, query.before)) {
          setMessage('历史记录的设备身份或顺序不一致，已停止回放。')
        } else if (data.storage === 'disabled') setMessage('此控制面未启用设备历史。')
        else if (data.storage === 'unavailable') setMessage('历史存储暂不可用。')
        else if (!data.items.length) setMessage('此页暂无历史采样。')
        else setPage(data)
      })
      .catch((error) => {
        if (controller.signal.aborted) return
        if (error instanceof ReadError && error.status === 403) {
          setDenied(true)
          setMessage('历史读取权限受限，请重新连接后核对权限。')
          return
        }
        setMessage(
          error instanceof ReadError && error.status === 404
            ? '未找到设备历史，当前 Mini 可能不支持此接口。'
            : failure(error),
        )
      })
    return () => controller.abort()
  }, [query, session, worker, deviceKey, vendor, kind, model])
  function load(before: number | null) {
    setPage(undefined)
    setMessage('')
    setQuery({ before })
  }
  return (
    <dialog
      ref={ref}
      className="odha"
      aria-label="设备历史回放"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className="odha-heading">
        <History size={20} />
        <div>
          <strong>设备历史回放</strong>
          <small>
            {worker} · #{device.device_index} {device.model}
          </small>
        </div>
        <button type="button" aria-label="关闭历史回放" onClick={close}>
          <X size={17} />
        </button>
      </div>
      {page ? (
        <Playback page={page} earlier={query.before !== null} load={load} />
      ) : (
        <div className="odha-status" role="status">
          <div>{message || '正在读取设备历史…'}</div>
          {message && <small>当前设备清单和本次会话曲线仍可独立查看。</small>}
          {message && !denied && (
            <div>
              <button onClick={() => load(query.before)}>重新读取</button>
              {query.before !== null && <button onClick={() => load(null)}>返回最近页</button>}
            </div>
          )}
        </div>
      )}
    </dialog>
  )
}

function Playback({
  page,
  earlier,
  load,
}: {
  page: HistoryPage
  earlier: boolean
  load: (n: number | null) => void
}) {
  const [speed, setSpeed] = useState(1)
  const [playing, setPlaying] = useState(false)
  const rows = page.items
  const last = rows.length - 1
  const [cursor, setCursor] = useState(last)
  const current = rows[cursor]
  const points = rows.map((r) => toPoint(r.device, instant(r.observed_at).getTime()))
  const sample = points[cursor]
  const pauseAt = (n: number) => {
    setPlaying(false)
    setCursor(n)
  }
  useEffect(() => {
    if (!playing) return
    if (cursor === last) {
      setPlaying(false)
      return
    }
    const timer = window.setTimeout(() => setCursor(cursor + 1), 1000 / speed)
    return () => window.clearTimeout(timer)
  }, [playing, cursor, last, speed])
  const pct = (value: number | null) => (value === null ? '—' : value.toFixed(0) + '%')
  return (
    <>
      <div className="odha-strip">
        <span>本地归档 · {earlier ? '较早页' : '最近页'}</span>
        <button onClick={() => load(page.next_before)} disabled={page.next_before === null}>
          <ArrowLeft size={14} />
          更早一页
        </button>
        <button onClick={() => load(null)}>{earlier ? '返回最近页' : '刷新归档'}</button>
      </div>
      <div className="odha-clock">
        <time>{dateTime(current.observed_at)}</time>
        <span>
          观测 #{current.seq} · {cursor + 1}/{rows.length}
        </span>
      </div>
      <div className="odha-readings">
        <span>
          显存占用 <b>{pct(sample.memPct)}</b>
        </span>
        <span>
          {sample.source === 'dcmi' ? 'AI Core' : '计算'}利用率 <b>{pct(sample.utilPct)}</b>
        </span>
        <span>
          温度 <b>{sample.tempC === null ? '—' : sample.tempC + '°C'}</b>
        </span>
        <span>
          功耗 <b>{sample.powerW === null ? '—' : sample.powerW + ' W'}</b>
        </span>
      </div>
      <div className="odh-root odha-plot">
        <div className="odha-grid">
          <div aria-hidden="true" className="odha-axis">
            <span>100%</span>
            <span>50%</span>
            <span>0%</span>
          </div>
          <DeviceTrend points={points} activeIdx={cursor} />
        </div>
        <input
          className="odh-slider"
          aria-label="归档样本位置"
          aria-valuetext={dateTime(current.observed_at)}
          type="range"
          min={0}
          max={last}
          value={cursor}
          disabled={!last}
          onChange={(e) => pauseAt(Number(e.target.value))}
        />
        <div className="odha-range">
          <time>{time(rows[0].observed_at)}</time>
          <span>按采样顺序</span>
          <time>{time(rows[last].observed_at)}</time>
        </div>
      </div>
      <div className="odha-transport">
        <button aria-label="上一条采样" disabled={!cursor} onClick={() => pauseAt(cursor - 1)}>
          <ChevronLeft size={17} />
        </button>
        <button
          className="ol-accent"
          disabled={!last}
          onClick={() => {
            if (!playing && cursor === last) setCursor(0)
            setPlaying(!playing)
          }}
        >
          {playing ? (
            <>
              <Pause size={14} />
              暂停
            </>
          ) : (
            <>
              <Play size={14} />
              播放
            </>
          )}
        </button>
        <button
          aria-label="下一条采样"
          disabled={cursor === last}
          onClick={() => pauseAt(cursor + 1)}
        >
          <ChevronRight size={17} />
        </button>
        <select
          aria-label="回放速度"
          value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
        >
          {[0.5, 1, 2, 4].map((v) => (
            <option key={v} value={v}>
              {v}×
            </option>
          ))}
        </select>
        <small>1× 每秒一条</small>
      </div>
      <div className="odha-details">
        <span>库存采集</span>
        <div>
          {dateTime(current.device.last_seen_at)} · {statusText(sample.health)}
        </div>
        <span>厂商遥测</span>
        <div>
          {sample.source
            ? sample.source.toUpperCase() + ' · ' + dateTime(sample.sampled)
            : '此时点无可用读数'}
        </div>
        <span>项目预留</span>
        <div>
          {sample.reserved
            ? sample.taskShort
              ? '当时预留 · 任务 #' + sample.taskShort
              : '当时预留，任务不可见'
            : '当时无本项目可见预留'}
        </div>
      </div>
      <small>仅反映采样时点的可见记录，无法据此判断设备是否空闲。</small>
    </>
  )
}
