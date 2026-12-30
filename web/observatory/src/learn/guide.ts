import type { Key } from './library.ts'

export type Board = {
  name: string
  result: string
  note?: string
  // Slots represent a count only. Text names also identify the occupying job.
  nodes?: { name: string; slots: (string | null)[] }[]
  rows?: string[][]
  headers?: string[]
  focus?: string
  formula?: string
}

export type Step = {
  basis: string
  stamp: string
  title: string
  detail: string
  boards: Board[]
  rule: string
  example: string
  question: string
  answer: string
  limit: string
  terms: string[]
  refs: Key[]
}

export type Guide = {
  name: string
  origin: string
  evidence: string
  count: number
  step: (index: number) => Step
  start?: number
  jump?: number
  jumpName?: string
  policy?: string
  other?: Guide
}

export const keyText = (score?: number[] | null) =>
  score?.length && score.every(Number.isFinite) ? '(' + score.join(', ') + ')' : '未记录评分'

export const miniKey = (policy: string) =>
  policy === 'binpack' ? '(P, −D, −C, −M)' : policy === 'spread' ? '(D, P, R)' : ''

export const miniRule =
  'C、M、G 分别是放置后的 CPU、内存和 GPU 占比。D 取三者最大值。P 在纯 CPU 任务选择带卡节点时是 1，其余是 0。R 是已有任务数。元组从左到右比，第一处较小者优先，再按节点 ID、设备 ID 序列升序比较。'

export const refusal = (reason: string) => {
  const reasons: Record<string, string> = {
    insufficient_gpu: '可用 GPU 不够',
    insufficient_gpu_memory: '显存筛选后卡数不足',
    gpu_model_mismatch: '型号筛选后卡数不足',
    insufficient_cpu: 'CPU 不足',
    insufficient_memory: '内存不足',
    worker_at_capacity: '并发已满',
    worker_not_online: '节点不在线',
    worker_overcommitted: '节点超配',
    label_mismatch: '标签不匹配',
    taint_not_tolerated: '存在未容忍的污点',
    runtime_mismatch: '运行时不匹配',
  }
  return Object.hasOwn(reasons, reason) ? reasons[reason] + ' · ' + reason : reason
}
