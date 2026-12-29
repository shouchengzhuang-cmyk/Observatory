import { useState, useEffect, useRef } from 'react'
import { X, Download } from 'lucide-react'
import type { Scenario, Run } from './types'
import { policies, compare, labels, num } from './model'
import { distribution, workload } from './batch'
import LabImport from './LabImport'
import './Research.css'

type Entry = { input: Scenario; name: string; digest: string }
export default function Research({
  run,
  history,
  close,
  apply,
}: {
  run: Run
  history: Entry[]
  close: () => void
  apply: (s: Scenario, name: string) => void
}) {
  const ref = useRef<HTMLDialogElement>(null),
    request = useRef<AbortController | null>(null)
  const [tab, setTab] = useState(0),
    [seed, setSeed] = useState('42'),
    [count, setCount] = useState('8')
  const [runs, setRuns] = useState<Run[]>([]),
    [loading, setLoading] = useState(false),
    [error, setError] = useState('')
  const size = run.input.cluster.gpus_per_worker
  const [weights, setWeights] = useState(
    () =>
      run.input.fit_weights?.map(String) ??
      Array.from({ length: size }, (_, i) =>
        !run.input.fit_target || run.input.fit_target === i + 1 ? '1' : '0',
      ),
  )
  useEffect(() => {
    ref.current?.showModal()
    return () => request.current?.abort()
  }, [])
  const total = weights.reduce((v, w) => v + Number(w), 0)
  const valid = total > 0 && weights.every((w) => w !== '' && +w >= 0 && +w <= 1e6)
  const input = { ...run.input, fit_target: 0, fit_weights: weights.map(Number) }
  const summaries = runs.length
    ? policies.map((p) => ({ policy: p, ...distribution(runs, p) }))
    : []
  function exportBatch() {
    const href = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify({
            schema: 'observatory.batch/v1',
            generator: 'fmix32-lcg32/v1',
            seed: +seed,
            count: runs.length,
            summaries,
            runs,
          }),
        ],
        { type: 'application/json' },
      ),
    )
    const link = document.createElement('a')
    link.href = href
    link.download = 'batch-' + seed + '.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(href), 1000)
  }
  async function batch() {
    if (loading) return
    setError('')
    setLoading(true)
    setRuns([])
    const ctrl = new AbortController()
    request.current = ctrl
    try {
      for (let i = 0; i < +count; i++) {
        const result = await compare(
          workload(input, +seed + i),
          AbortSignal.any([ctrl.signal, AbortSignal.timeout(15000)]),
          true,
        )
        for (const p of policies) distribution([result], p)
        setRuns((prev) => [...prev, result])
      }
    } catch (e) {
      setError(ctrl.signal.aborted ? '已停止，保留已完成组。' : String(e))
    } finally {
      setLoading(false)
    }
  }
  return (
    <dialog className="research" ref={ref} onCancel={close}>
      <nav>
        {['Fit 需求先验', '批量基准', 'GPU Scheduler Lab'].map((s, i) => (
          <button key={s} aria-pressed={i === tab} onClick={() => setTab(i)}>
            {s}
          </button>
        ))}
        <div className="spacer" />
        <button aria-label="关闭研究面板" onClick={close}>
          <X />
        </button>
      </nav>
      <div hidden={tab !== 2}>
        <LabImport />
      </div>
      {tab !== 2 && (
        <section>
          <h2>{tab ? '同负载策略对照' : '下一项任务需要多少张卡？'}</h2>
          <p>
            {size} 卡 / 节点 · {run.input.cluster.worker_count} 节点 · Simulation　权重只用于 Fit
            评分。批量实验沿用下方先验。
          </p>
          <fieldset disabled={loading} onChange={() => setRuns([])}>
            <div className="prior">
              {weights.map((w, i) => (
                <label key={i}>
                  {i + 1} 卡
                  <span>
                    <i style={{ width: (valid ? (100 * +w) / total : 0) + '%' }} />
                  </span>
                  <input
                    type="number"
                    min="0"
                    max="1000000"
                    step="any"
                    value={w}
                    onChange={(e) =>
                      setWeights(weights.map((v, k) => (k === i ? e.target.value : v)))
                    }
                  />
                </label>
              ))}
            </div>
            <div className="actions">
              <button
                onClick={() => {
                  setRuns([])
                  setWeights(weights.map(() => '1'))
                }}
              >
                均匀
              </button>
              <select
                aria-label="单点先验"
                value=""
                onChange={(e) =>
                  setWeights(weights.map((_, i) => (i + 1 === +e.target.value ? '1' : '0')))
                }
              >
                <option value="" disabled>
                  单点先验
                </option>
                {weights.map((_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1} 卡
                  </option>
                ))}
              </select>
              <select
                aria-label="历史样本"
                value=""
                onChange={(e) => {
                  const jobs = history[+e.target.value].input.jobs
                  setWeights(
                    weights.map((_, i) => String(jobs.filter((j) => j.gpu_count === i + 1).length)),
                  )
                }}
              >
                <option value="" disabled>
                  从历史运行估计
                </option>
                {history.map(
                  (h, i) =>
                    h.digest !== run.input_digest &&
                    h.input.jobs.every((j) => j.gpu_count <= size) && (
                      <option key={i} value={i}>
                        {h.name} · {h.digest.slice(0, 6)}
                      </option>
                    ),
                )}
              </select>
              {!tab && (
                <button
                  className="runBatch"
                  disabled={!valid}
                  onClick={() => apply(input, 'Fit · 自定义先验')}
                >
                  重新计算
                </button>
              )}
            </div>
            {!valid && <p role="alert">每项须在 0 到 1,000,000 之间，至少一项为正。</p>}
            {!tab ? (
              <p>
                历史估计使用你选定的另一份实验的需求频数。请选用独立历史样本，避免用评估集调参。当前实验不会自动参与估计。
              </p>
            ) : (
              <>
                <p>
                  每组 16 个任务，种子逐组加一。需求均匀抽样，到达间隔 0–3 s，运行 2–20 s。每卡 2
                  核、8 GiB，按节点上限截断。
                </p>
                <div className="actions">
                  种子
                  <input
                    aria-label="种子"
                    type="number"
                    value={seed}
                    onChange={(e) => setSeed(e.target.value)}
                  />
                  组数
                  <input
                    aria-label="组数"
                    type="number"
                    value={count}
                    onChange={(e) => setCount(e.target.value)}
                  />
                  <button
                    className="runBatch"
                    disabled={
                      !valid ||
                      !seed ||
                      !Number.isInteger(+seed) ||
                      +seed < 0 ||
                      +seed > 4294967280 ||
                      !Number.isInteger(+count) ||
                      +count < 1 ||
                      +count > 16
                    }
                    onClick={batch}
                  >
                    {loading ? runs.length + ' / ' + count : '运行基准'}
                  </button>
                  1–16 组
                </div>
              </>
            )}
          </fieldset>
          {loading && <button onClick={() => request.current?.abort()}>停止计算</button>}
          {error && <p role="alert">{error}</p>}
          {!!tab && runs.length > 0 && (
            <>
              <table>
                <thead>
                  <tr>
                    {[
                      '策略',
                      'P50',
                      'P95',
                      'P99',
                      '任务/s',
                      '总工期 s',
                      '分配率',
                      '严格卡秒',
                      '旧卡秒',
                    ].map((s) => (
                      <th key={s}>{s}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {summaries.map((s) => (
                    <tr key={s.policy}>
                      <td>{labels[s.policy]}</td>
                      {[s.p50, s.p95, s.p99, s.jobsPerSecond, s.duration].map((v, i) => (
                        <td key={i}>{num(v)}</td>
                      ))}
                      <td>{num(s.allocatedPercent)}%</td>
                      <td>{s.strict}</td>
                      <td>{s.legacy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                合并 {runs.length * 16}{' '}
                项任务的首次等待秒数，按最近秩取分位。总工期按组求和。点击种子回放。
              </p>
              <div className="actions">
                {runs.map((r, i) => (
                  <button
                    key={i}
                    disabled={loading}
                    onClick={() => apply(r.input, '种子 ' + (+seed + i))}
                  >
                    {+seed + i}
                  </button>
                ))}
                <button disabled={loading} onClick={exportBatch}>
                  <Download />
                  导出批次
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </dialog>
  )
}
