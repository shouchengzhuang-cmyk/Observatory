import { instant, useFeed, time, statusText, type Connected } from './LiveData'
import Teach from './learn/Teach'
import { Fresh, Empty } from './LivePanels'
import { ShieldCheck } from 'lucide-react'
type Attempt = {
  attempt: number
  execution_id: string
  worker_id: string | null
  status: string
  assigned_at: string
  started_at: string | null
  finished_at: string | null
  error_category: string | null
  error_code: string | null
  lease_expired: boolean
  fence: 'lease_revoked' | 'superseded' | 'current' | 'unobserved'
  reserved_at: string | null
  released_at: string | null
  release_reason: string | null
  gpu_count: number | null
}
export type Data = {
  status: string
  observed_at: string
  demo_check?: {
    execution_id: string
    checked_at: string
    renewal_accepted: boolean
    completion_accepted: boolean
  } | null
  task_id: string
  lease_state: 'active' | 'none' | 'expired'
  lease_expires_at: string | null
  current_execution_id: string | null
  retry_count: number
  recovery_count: number
  next_attempt_at: string | null
  attempts: Attempt[]
  events: { sequence: number; execution_id: string | null; status: string; created_at: string }[]
  outbox: {
    id: string
    event_type: string
    created_at: string
    processed_at: string | null
    attempts: number
  }[]
  gaps: string[]
  truncated: boolean
}
const fence = {
  lease_revoked: '租约已撤销',
  superseded: '执行权已转移',
  current: '当前执行',
  unobserved: '未观测到围栏变化',
}
function ExecutionScale({ data }: { data: Data }) {
  const intervals = data.attempts.flatMap((a) => {
    const start = instant(a.assigned_at).getTime()
    const finish =
      a.finished_at ?? (a.execution_id === data.current_execution_id ? data.observed_at : null)
    if (!finish) return []
    const end = instant(finish).getTime()
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? [{ a, start, end }] : []
  })
  if (!intervals.length) return null
  const start = Math.min(...intervals.map((r) => r.start))
  const end = Math.max(...intervals.map((r) => r.end))
  if (start === end) return null
  const percent = (duration: number) => (100 * duration) / (end - start) + '%'
  return (
    <div className="ot-scale">
      <div>
        <time>{time(start)}</time>
        <span>执行跨度 · {Number(((end - start) / 1000).toFixed(2))} s</span>
        <time>{time(end)}</time>
      </div>
      <svg
        className="ot-duration"
        role="img"
        aria-label="从分配到结束或最近一次观测，空白段不属于已知执行"
      >
        {intervals.map(({ a, start: s, end: e }) => (
          <rect
            key={a.execution_id}
            x={percent(s - start)}
            width={percent(e - s)}
            height="10"
            fill={a.lease_expired || a.error_code ? '#feb75f' : '#59e1c0'}
          >
            <title>
              #{a.attempt} · {statusText(a.status)} · {(e - s) / 1000} s
            </title>
          </rect>
        ))}
      </svg>
    </div>
  )
}
export function Recovery({
  id,
  session,
  refresh,
  listStatus,
}: Connected & { id: string; listStatus: string }) {
  const feed = useFeed<Data>(
    session,
    'api/v1/observatory/tasks/' + encodeURIComponent(id) + '/recovery',
    refresh,
    2000,
  )
  const data = feed.data?.task_id === id ? feed.data : undefined
  return (
    <section className="ot-recovery">
      <header>
        <h3>
          <ShieldCheck />
          执行与恢复
        </h3>
        <Fresh feed={feed} />
      </header>
      {!data ? (
        <Empty>{feed.error ?? '正在核对执行记录'}</Empty>
      ) : (
        <>
          {data.status !== listStatus && (
            <p role="status" className="ot-hint">
              采样不同步 · 恢复链 {time(data.observed_at)} 为{statusText(data.status)}，任务列表为
              {statusText(listStatus)}
            </p>
          )}
          <div className="ot-notes">
            <span>
              租约 · {{ active: '有效', expired: '已过期', none: '无活动租约' }[data.lease_state]}{' '}
              {data.lease_expires_at && time(data.lease_expires_at)}
            </span>
            <span>重试 {data.retry_count}</span>
            <span>恢复 {data.recovery_count}</span>
            {data.next_attempt_at && <span>下次尝试 {time(data.next_attempt_at)}</span>}
          </div>
          {data.demo_check && (
            <div
              className="ot-check"
              data-bad={data.demo_check.renewal_accepted || data.demo_check.completion_accepted}
            >
              <b>旧执行隔离实测 · {data.demo_check.execution_id.slice(0, 8)}</b>
              <span>续租{data.demo_check.renewal_accepted ? '被接受' : '被拒绝'}</span>
              <span>写回{data.demo_check.completion_accepted ? '被接受' : '被拒绝'}</span>
              <small>{time(data.demo_check.checked_at)} · 本机探测，事务均回滚</small>
            </div>
          )}
          <ExecutionScale data={data} />
          {data.attempts.length > 1 && (
            <div className="ot-transfer">
              {data.attempts.slice(1).map((a, i) => {
                const prior = data.attempts[i]
                const elapsed = prior.released_at
                  ? instant(a.assigned_at).getTime() - instant(prior.released_at).getTime()
                  : null
                const known = elapsed !== null && elapsed >= 0 && a.attempt === prior.attempt + 1
                return (
                  <div key={a.execution_id}>
                    <b>
                      #{prior.attempt} {prior.worker_id ?? '未知节点'}
                    </b>
                    <span>
                      {known ? '释放后 ' + (elapsed / 1000).toFixed(2) + ' s 重派' : '间隔未确认'}
                    </span>
                    <b>
                      #{a.attempt} {a.worker_id ?? '未知节点'}
                    </b>
                  </div>
                )
              })}
            </div>
          )}
          {data.attempts.length === 0 && <Empty>暂无执行记录</Empty>}
          {data.attempts.map((a, index) => (
            <div
              key={a.execution_id}
              className="ot-attempt"
              data-bad={!!a.error_code || a.lease_expired}
            >
              <div>
                <b>
                  #{a.attempt}　{statusText(a.status)}
                </b>{' '}
                · {a.worker_id ?? '未记录节点'}
                <code title={a.execution_id}>{a.execution_id.slice(0, 8)}</code>
                {!feed.error && (
                  <Teach
                    className="ol-link"
                    label="讲解本次执行"
                    source={{ mode: 'recovery', data, index }}
                  />
                )}
              </div>
              <div className="ot-steps">
                {(
                  [
                    ['预留', a.reserved_at],
                    ['分配', a.assigned_at],
                    ['启动', a.started_at],
                    ['结束', a.finished_at],
                    ['释放', a.released_at],
                  ] as const
                ).map(([name, at]) => (
                  <div key={name} data-seen={!!at}>
                    {name}
                    <time title={at ?? '无时间记录'}>{at ? time(at) : '—'}</time>
                  </div>
                ))}
              </div>
              <small>
                {fence[a.fence]} · {a.gpu_count ?? '—'} GPU{' '}
                {a.release_reason && ' · ' + a.release_reason}
              </small>
              {(a.error_code || a.error_category) && (
                <div className="ot-error">
                  {[a.error_category, a.error_code].filter(Boolean).join(' / ')}
                </div>
              )}
            </div>
          ))}
          <details>
            <summary>Outbox · {data.outbox.length} 条投递记录</summary>
            {data.outbox.map((o) => (
              <p key={o.id}>
                {time(o.created_at)} · {o.event_type} ·{' '}
                {o.processed_at ? '已处理 ' + time(o.processed_at) : '未处理'} · 投递失败{' '}
                {o.attempts}
              </p>
            ))}
            {!data.outbox.length && <p>暂无可关联记录，无法判断投递过程。</p>}
          </details>
          {data.truncated && <p>仅展示返回范围内的记录</p>}
          {data.gaps.map((g, i) => (
            <p key={i}>{g}</p>
          ))}
        </>
      )}
    </section>
  )
}
