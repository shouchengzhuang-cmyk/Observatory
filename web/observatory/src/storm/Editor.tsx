import { useRef, useState } from 'react'
import { CirclePlus, FileUp, RotateCcw, X } from 'lucide-react'
import { faultNames, type Catalog, type Config, type Fault } from './model'

type Field = { [K in keyof Config]: Config[K] extends number ? K : never }[keyof Config] & string
type Range = [Field, string, number, number, number?]
const cluster: Range[] = [
  ['nodes', '节点', 1, 6],
  ['replicas', '每节点副本', 1, 3],
  ['slots', '每副本槽位', 1, 8],
]
const load: Range[] = [
  ['count', '请求数', 1, 200],
  ['rate', '到达 / s', 0.5, 50, 0.1],
  ['concurrency', '并发', 1, 32],
  ['tenants', '租户', 1, 4],
  ['input_tokens', '输入 Token', 1, 2048],
  ['output_tokens', '输出 Token', 1, 256],
]
const more: Range[] = [
  ['sla_ms', 'SLA · ms', 50, 30000],
  ['timeout_ms', '超时 · ms', 100, 30000],
  ['seed', '随机种子', 0, 2147483647],
  ['speed', '时间倍率', 0.1, 1000000, 0.1],
]
const patterns = {
  constant: '平稳',
  poisson: '泊松',
  burst: '突发',
  step: '阶跃',
  mixed: '混合',
  atlas: 'PAI 轨迹',
}
export function FaultSelect({
  value,
  options,
  change,
}: {
  value: Fault
  options: Fault[]
  change: (f: Fault) => void
}) {
  return (
    <select aria-label="故障类型" value={value} onChange={(e) => change(e.target.value as Fault)}>
      {options.map((f) => (
        <option key={f} value={f}>
          {faultNames[f] ?? f}
        </option>
      ))}
    </select>
  )
}
export default function Editor({
  catalog,
  config: c,
  set,
  locked,
  onEdit,
}: {
  catalog: Catalog
  config: Config
  set: (v: Config) => void
  locked: boolean
  onEdit: () => void
}) {
  const [note, warn] = useState('')
  const importNumber = useRef(0)
  const preset = catalog.presets.find((x) => x.id === c.preset)
  const change = (delta: Partial<Config>) => {
    importNumber.current++
    warn('')
    set({ ...c, ...delta })
    onEdit()
  }
  const fields = (ranges: Range[]) =>
    ranges.map(([key, label, min, max, step = 1]) => (
      <label key={key}>
        {label}
        <input
          required
          type="number"
          min={min}
          max={max}
          step={step}
          value={Number.isFinite(c[key]) ? c[key] : ''}
          onChange={(e) => change({ [key]: e.target.valueAsNumber })}
        />
      </label>
    ))
  const faults = c.faults
  const total = c.nodes * c.replicas
  async function upload(file: File) {
    const id = ++importNumber.current
    try {
      if (file.size > 131072 || !file.size) throw Error()
      const csv = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (!csv.trim() || csv.includes('\0')) throw Error()
      if (id === importNumber.current) change({ atlas_csv: csv })
    } catch {
      if (id === importNumber.current) warn('请选择有效的 UTF-8 CSV，内容须在 128 KiB 内。')
    }
  }
  return (
    <fieldset disabled={locked} className="st-config">
      <div className="st-line">
        <h2>实验配置</h2>
        <button type="button" onClick={() => preset && change(preset.config)} title="恢复所选预设">
          <RotateCcw />
          重置
        </button>
      </div>
      <select
        aria-label="实验预设"
        className="st-preset"
        value={c.preset}
        onChange={(e) => change(catalog.presets.find((x) => x.id === e.target.value)!.config)}
      >
        {catalog.presets.map((p) => (
          <option value={p.id} key={p.id}>
            {p.id} · {p.name}
          </option>
        ))}
      </select>
      <p>{preset?.description}</p>
      <h3>集群规格</h3>
      <div className="st-fields st-three">{fields(cluster)}</div>
      {total > 12 && <p role="alert">总副本数不得超过 12。</p>}
      <div className="st-fields">
        <label>
          性能档位
          <select
            value={c.profile}
            onChange={(e) => change({ profile: e.target.value as Config['profile'] })}
          >
            <option value="balanced">均衡</option>
            <option value="fast">高速</option>
            <option value="mixed">混合</option>
          </select>
        </label>
        <label>
          策略
          <select
            disabled={c.preset === '07'}
            value={c.preset === '07' ? 'ab' : c.policy}
            onChange={(e) => change({ policy: e.target.value as Config['policy'] })}
          >
            <option value="pack">Pack</option>
            <option value="spread">Spread</option>
            {c.preset === '07' && <option value="ab">A → B</option>}
          </select>
        </label>
      </div>
      <h3>流量与负载</h3>
      <div className="st-fields">
        <label>
          到达模式
          <select
            value={c.pattern}
            onChange={(e) =>
              change({ pattern: e.target.value as Config['pattern'], atlas_csv: null })
            }
          >
            {Object.entries(patterns).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          传输方式
          <select
            value={String(c.stream)}
            onChange={(e) => change({ stream: e.target.value === 'true' })}
          >
            <option value="true">SSE 流式</option>
            <option value="false">非流式</option>
          </select>
        </label>
      </div>
      {c.pattern === 'atlas' && (
        <div className="st-upload">
          <label>
            <FileUp />
            {c.atlas_csv ? '替换 PAI CSV' : '导入 PAI CSV'}
            <input
              type="file"
              accept=".csv"
              onChange={(e) => {
                const f = e.target.files?.[0]
                if (f) void upload(f)
                e.target.value = ''
              }}
            />
          </label>
          {c.atlas_csv ? (
            <button type="button" onClick={() => change({ atlas_csv: null })}>
              恢复内置
            </button>
          ) : (
            <small>内置样本</small>
          )}
          <small>UTF-8 · ≤ 128 KiB · 仅限获授权脱敏数据</small>
          <details>
            <summary>CSV 字段与约束</summary>
            <p>job_id, num_inst, submit_time, num_cpu, num_gpu, gpu_type, duration</p>
            <p>PAI v2020 · 时间单位秒。单实例、T4、整卡。推理 Token 另行合成。</p>
          </details>
          {note && <p role="alert">{note}</p>}
        </div>
      )}
      <div className="st-fields">{fields(load)}</div>
      <details>
        <summary>时限与随机种子</summary>
        <div className="st-fields">{fields(more)}</div>
      </details>
      <details open={faults.length > 0}>
        <summary>计划故障 · {faults.length}</summary>
        {faults.map((f, i) => {
          const patch = (v: Partial<typeof f>) =>
            change({ faults: faults.map((x, j) => (i === j ? { ...x, ...v } : x)) })
          return (
            <div key={i} className="st-fault">
              <div className="st-line">
                <FaultSelect
                  options={catalog.faults}
                  value={f.kind}
                  change={(kind) => patch({ kind })}
                />
                <select
                  aria-label="目标副本"
                  required
                  value={f.replica_id}
                  onChange={(e) => patch({ replica_id: e.target.value })}
                >
                  {Array.from({ length: Math.min(total, 12) }, (_, j) => (
                    <option key={j}>r{j + 1}</option>
                  ))}
                </select>
                <button
                  type="button"
                  aria-label="删除故障"
                  onClick={() => change({ faults: faults.filter((_, j) => i !== j) })}
                >
                  <X />
                </button>
              </div>
              {Number(f.replica_id.slice(1)) > total && (
                <p role="alert">目标 {f.replica_id} 超出范围，请重新指定。</p>
              )}
              <div className="st-fields">
                {(['at_ms', 'duration_ms'] as const).map((k) => (
                  <label key={k}>
                    {k === 'at_ms' ? '起点' : '持续'} · ms
                    <input
                      required
                      type="number"
                      min={k === 'at_ms' ? 0 : 200}
                      max={k === 'duration_ms' ? 15000 : 100000}
                      value={Number.isFinite(f[k]) ? f[k] : ''}
                      onChange={(e) => patch({ [k]: e.target.valueAsNumber })}
                    />
                  </label>
                ))}
              </div>
            </div>
          )
        })}
        <button
          type="button"
          disabled={!catalog.faults.length || faults.length >= 16}
          onClick={() =>
            change({
              faults: [
                ...faults,
                { kind: catalog.faults[0], at_ms: 1000, duration_ms: 1500, replica_id: 'r1' },
              ],
            })
          }
        >
          <CirclePlus />
          添加计划
        </button>
      </details>
    </fieldset>
  )
}
