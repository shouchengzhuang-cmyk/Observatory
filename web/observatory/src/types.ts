export type Job = {
  id: number
  arrival_time: number
  duration_seconds: number
  gpu_count: number
  cpu_millicores: number
  memory_mb: number
  priority: number
}
export type Cluster = {
  worker_count: number
  gpus_per_worker: number
  worker_cpu_millicores: number
  worker_memory_mb: number
  worker_concurrency: number
}
export type Scenario = { cluster: Cluster; jobs: Job[]; fit_target: number; fit_weights?: number[] }
export type Policy = 'binpack' | 'spread' | 'fit'
export type Candidate = {
  node: number
  free: number
  score: number[] | null
  reason: string | null
}
export type Tick = {
  time: number
  kind: 'arrive' | 'wait' | 'place' | 'finish' | 'preempt'
  job: number
  node: number | null
  candidates: Candidate[]
}
export type Summary = {
  fragmented_gpu_seconds: number
  fragmentation_events: number
  makespan_seconds: number
  average_queue_latency_seconds: number
  utilization_percent: number
  p95_queue_latency_seconds: number
  peak_active_workers: number
  completed_jobs: number
}
export type Result = {
  blocking?: Record<string, number> | null
  summary: Summary
  events: Tick[]
  trace_available: boolean
}
export type Run = {
  schema_version: 'lab.v1'
  engine: string
  execution_mode: 'simulation'
  input: Scenario
  input_digest: string
  results: Record<Policy, Result>
}
