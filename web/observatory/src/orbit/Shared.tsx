import { useEffect, useRef, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { delta, fmt, numeric, pct, signed } from './model'

export function Dialog({
  title,
  close,
  children,
  busy = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  busy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <div className="orb-title">
        <h2>{title}</h2>
        <button disabled={busy} type="button" aria-label="关闭窗口" onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}

export function Pager({
  page,
  size,
  total,
  go,
  name,
}: {
  page: number
  size: number
  total: number
  go: (p: number) => void
  name: string
}) {
  const count = Math.ceil(total / size)
  if (count < 2) return null
  return (
    <div className="orb-pager">
      <button
        type="button"
        aria-label={name + '上一页'}
        disabled={page === 0}
        onClick={() => go(page - 1)}
      >
        <ChevronLeft />
      </button>
      <span>
        {page + 1} / {count}
      </span>
      <button
        type="button"
        aria-label={name + '下一页'}
        disabled={page >= count - 1}
        onClick={() => go(page + 1)}
      >
        <ChevronRight />
      </button>
    </div>
  )
}

export const metricDefs: Record<string, { name: string; high?: boolean; ratio?: boolean }> = {
  throughput: { name: '吞吐量 · 作业/s', high: true },
  p95_wait: { name: 'P95 等待 · s' },
  jain_fairness: { name: 'Jain 公平指数', high: true },
  utilization: { name: '加速卡利用率', ratio: true, high: true },
  mean_wait: { name: '平均等待 · s' },
  p50_wait: { name: 'P50 等待 · s' },
  p99_wait: { name: 'P99 等待 · s' },
  mean_jct: { name: '平均 JCT · s' },
  makespan: { name: '总时长 · s' },
  sla_violation_rate: { name: 'SLA 违约率', ratio: true },
  fragmentation: { name: '资源碎片率', ratio: true },
  memory_waste: { name: '显存浪费率', ratio: true },
  preemptions: { name: '抢占次数' },
  recovery_cost: { name: '恢复开销 · s' },
  completion_rate: { name: '完成率', high: true, ratio: true },
  submitted: { name: '提交作业' },
  completed: { name: '完成作业', high: true },
}
export function metric(key: string, n?: number | null) {
  return metricDefs[key]?.ratio ? pct(n) : fmt(n)
}

export function Change({
  name,
  value,
  base,
}: {
  name: string
  value?: number | null
  base?: number | null
}) {
  const change = delta(value, base)
  if (!numeric(change)) return <span className="orb-muted">—</span>
  const neutral = name === 'submitted' || change === 0
  const better = metricDefs[name]?.high ? change > 0 : change < 0
  return (
    <span className={neutral ? 'orb-muted' : better ? 'orb-green' : 'orb-coral'}>
      {metricDefs[name]?.ratio ? signed(change * 100) + ' 个百分点' : signed(change)}
    </span>
  )
}
