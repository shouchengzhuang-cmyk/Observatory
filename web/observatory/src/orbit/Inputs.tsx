import { useState } from 'react'
import { Camera, Download, FileUp, Play, SlidersHorizontal } from 'lucide-react'
import {
  captureName,
  label,
  sources,
  v3,
  type Capture,
  type Params,
  type SnapshotEntry,
  type Source,
  type Status,
  type Trial,
} from './model'
import { Dialog } from './Shared'

const native = ['fifo', 'binpack', 'spread', 'topology', 'backfill', 'preemptive']
const mini = ['mini-binpack', 'mini-spread']

export function available(status: Status, source: Source, capture?: Capture, scenario?: string) {
  if (source === 'scenario') return status.scenarios.find((s) => s.id === scenario)?.policies ?? []
  if (source === 'snapshot' && (!capture || v3(capture))) return mini
  return native
}
export function initial(
  status: Status,
  source: Source,
  capture?: Capture,
  scenario?: string,
): Trial {
  const scene = source === 'scenario' ? scenario || status.scenarios[0]?.id : undefined
  const choices = available(status, source, capture, scene)
  return {
    source,
    scenario: scene,
    snapshot_id: source === 'snapshot' ? capture?.id : undefined,
    policies: choices === native ? ['binpack', 'spread'] : choices.slice(0, 2),
    seeds: [42],
    timeout_seconds: 120,
    params: {
      ...(source === 'synthetic' || source === 'trace'
        ? { nodes: 4, gpus_per_node: 4, topology: 'any' }
        : {}),
      ...(source === 'synthetic' ? { jobs: 48, tenants: 3, profile: 'mixed' } : {}),
    },
  }
}

const parseSeeds = (s: string) =>
  s
    .trim()
    .split(/[\s,，]+/)
    .map((t) => (/^\d+$/.test(t) ? Number(t) : NaN))

export function Inputs({
  status,
  trial,
  capture,
  entries,
  locked,
  change,
  load,
  collect,
  download,
  upload,
  start,
}: {
  status: Status
  trial: Trial
  capture?: Capture
  entries: SnapshotEntry[]
  locked: boolean
  change: (trial: Trial) => void
  load: (id: string) => void
  collect: () => void
  download: (id: string) => void
  upload: () => void
  start: (trial: Trial) => void
}) {
  const { source, params, policies, scenario } = trial
  const [seedText, setSeeds] = useState(trial.seeds.join(', '))
  const seeds = parseSeeds(seedText)
  const snapshot = source === 'snapshot'
  const cluster = source === 'synthetic' || source === 'trace'
  const choices = available(status, source, capture, scenario)
  const minPolicies = source === 'scenario' && choices.length === 1 ? 1 : 2
  const fault = !!params.fault_node
  const tasks =
    source === 'synthetic' ? params.jobs : snapshot ? capture?.snapshot.tasks.length : undefined
  const size = tasks == null ? null : tasks * policies.length * seeds.length
  const issue = !status.lab
    ? 'Lab 暂不可用，仍可查历史、复验与回滚。'
    : snapshot && !capture
      ? '请先采集或导入快照。'
      : source === 'scenario' && !scenario
        ? '当前 Lab 没有可用的原生场景。'
        : policies.length < minPolicies || policies.length > 8
          ? '请选择 ' + minPolicies + '–8 种策略。'
          : seeds.length > 8 ||
              new Set(seeds).size !== seeds.length ||
              seeds.some((n) => !Number.isInteger(n) || n > 2147483647)
            ? '输入 1–8 个不同的种子，范围 0–2147483647。'
            : size != null && size > 50000
              ? '作业数 × 策略数 × 种子数不能超过 50000。'
              : fault && (params.recover_at ?? 0) <= (params.fault_at ?? 0)
                ? '恢复时刻须晚于故障时刻。'
                : ''
  function param(values: Params) {
    change({ ...trial, params: { ...params, ...values } })
  }
  function reset(src: Source, id?: string) {
    const next = initial(status, src, capture, id)
    setSeeds(next.seeds.join(', '))
    change(next)
  }
  return (
    <form
      className="orb-config"
      onSubmit={(e) => {
        e.preventDefault()
        if (!locked && !issue) start({ ...trial, seeds })
      }}
    >
      <fieldset disabled={locked}>
        <div className="orb-title">
          <h2>
            <SlidersHorizontal /> 实验配置
          </h2>
          <button type="button" className="orb-text" onClick={upload}>
            <FileUp />
            导入数据
          </button>
        </div>
        <label>
          工作负载来源
          <select value={source} onChange={(e) => reset(e.target.value as Source)}>
            {Object.entries(sources).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {snapshot && (
          <>
            <div className="orb-row">
              <button
                type="button"
                disabled={!status.mini}
                className="orb-wide orb-accent"
                onClick={collect}
              >
                <Camera />
                采集当前集群
              </button>
              <button
                type="button"
                aria-label="导出快照"
                title="导出快照 JSON"
                disabled={!capture}
                onClick={() => capture && download(capture.id)}
              >
                <Download />
              </button>
            </div>
            {entries.length > 0 && (
              <label>
                历史快照 · {entries.length}
                <select value={capture?.id ?? ''} onChange={(e) => load(e.target.value)}>
                  {!capture && (
                    <option value="" disabled>
                      选择已保存的快照
                    </option>
                  )}
                  {entries.map((s) => (
                    <option value={s.id} key={s.id}>
                      {captureName(s)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        {source === 'scenario' && (
          <label>
            研究场景
            <select value={scenario ?? ''} onChange={(e) => reset(source, e.target.value)}>
              {status.scenarios.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {cluster && (
          <>
            <div className="orb-pair">
              <label>
                节点数
                <input
                  type="number"
                  required
                  min="1"
                  max="128"
                  value={params.nodes ?? ''}
                  onChange={(e) => {
                    const n = +e.target.value
                    param({
                      nodes: n || undefined,
                      ...(fault && Number(params.fault_node!.slice(5)) >= n
                        ? { fault_node: 'node-000' }
                        : {}),
                    })
                  }}
                />
              </label>
              <label>
                每节点卡数
                <input
                  type="number"
                  required
                  min="1"
                  max="16"
                  value={params.gpus_per_node ?? ''}
                  onChange={(e) => param({ gpus_per_node: +e.target.value || undefined })}
                />
              </label>
            </div>
            {source === 'synthetic' && (
              <>
                <div className="orb-pair">
                  <label>
                    作业数
                    <input
                      type="number"
                      min="1"
                      max="10000"
                      required
                      value={params.jobs ?? ''}
                      onChange={(e) => param({ jobs: +e.target.value || undefined })}
                    />
                  </label>
                  <label>
                    租户数
                    <input
                      type="number"
                      min="1"
                      max="64"
                      required
                      value={params.tenants ?? ''}
                      onChange={(e) => param({ tenants: +e.target.value || undefined })}
                    />
                  </label>
                </div>
                <label>
                  负载特征
                  <select
                    value={params.profile ?? 'mixed'}
                    onChange={(e) => param({ profile: e.target.value })}
                  >
                    <option value="mixed">混合需求</option>
                    <option value="fragmentation">高碎片</option>
                    <option value="burst">突发争抢</option>
                    <option value="backfill">预留与回填</option>
                    <option value="topology">拓扑约束</option>
                  </select>
                </label>
              </>
            )}
            <label>
              作业拓扑
              <select
                value={params.topology ?? 'any'}
                onChange={(e) => param({ topology: e.target.value })}
              >
                <option value="any">不限节点</option>
                <option value="require_same_node">同一节点</option>
                <option value="require_same_rack">同一机架</option>
              </select>
            </label>
          </>
        )}
        <div className="orb-title">
          <h3>比较策略</h3>
          <small>{choices === mini ? 'Mini 单机映射' : '仅研究'}</small>
        </div>
        <div className="orb-checks">
          {choices.map((p) => (
            <label key={p} title={p}>
              <input
                type="checkbox"
                value={p}
                checked={policies.includes(p)}
                onChange={(e) =>
                  change({
                    ...trial,
                    policies: e.target.checked
                      ? [...policies, p]
                      : policies.filter((item) => item !== p),
                  })
                }
              />
              {label(p)}
            </label>
          ))}
        </div>
        <label>
          随机种子 · 逗号分隔
          <input
            type="text"
            value={seedText}
            required
            maxLength={128}
            onChange={(e) => {
              setSeeds(e.target.value)
              change({ ...trial, seeds: parseSeeds(e.target.value) })
            }}
          />
        </label>
        <details>
          <summary>运行参数{cluster ? '与节点故障' : ''}</summary>
          <div className="orb-pair">
            <label>
              超时 · s
              <input
                type="number"
                required
                min="1"
                max="600"
                value={trial.timeout_seconds ?? ''}
                onChange={(e) =>
                  change({
                    ...trial,
                    timeout_seconds: +e.target.value || undefined,
                  })
                }
              />
            </label>
            <label>
              时长扰动 · %
              <input
                type="number"
                min="0"
                max="50"
                step="any"
                value={params.jitter === undefined ? '' : +(params.jitter * 100).toFixed(6)}
                placeholder="0"
                onChange={(e) =>
                  param({
                    jitter: e.target.value === '' ? undefined : +e.target.value / 100,
                  })
                }
              />
            </label>
          </div>
          <small>每轮各策略共享同一输入。静态输入无扰动时，重复种子不增加独立样本。</small>
          {snapshot && !!params.jitter && (
            <p className="orb-warn">时长扰动会改变原始负载。此实验仅供研究，不能应用到 Mini。</p>
          )}
          {cluster && (
            <>
              <label>
                模拟故障节点
                <select
                  value={params.fault_node ?? ''}
                  onChange={(e) =>
                    param(
                      e.target.value
                        ? {
                            fault_node: e.target.value,
                            fault_at: params.fault_at ?? 2,
                            recover_at: params.recover_at ?? 8,
                          }
                        : {
                            fault_node: undefined,
                            fault_at: undefined,
                            recover_at: undefined,
                          },
                    )
                  }
                >
                  <option value="">无故障</option>
                  {Array.from({ length: Math.min(128, Math.max(1, params.nodes ?? 1)) }, (_, i) => {
                    const name = 'node-' + String(i).padStart(3, '0')
                    return (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    )
                  })}
                </select>
              </label>
              {fault && (
                <div className="orb-pair">
                  <label>
                    离线 · s
                    <input
                      type="number"
                      required
                      min="0"
                      max="10000000"
                      step="any"
                      value={params.fault_at ?? ''}
                      onChange={(e) =>
                        param({
                          fault_at: e.target.value === '' ? undefined : +e.target.value,
                        })
                      }
                    />
                  </label>
                  <label>
                    恢复 · s
                    <input
                      type="number"
                      required
                      min="0"
                      max="10000000"
                      step="any"
                      value={params.recover_at ?? ''}
                      onChange={(e) =>
                        param({
                          recover_at: e.target.value === '' ? undefined : +e.target.value,
                        })
                      }
                    />
                  </label>
                </div>
              )}
            </>
          )}
        </details>
        <button disabled={!!issue} type="submit" className="orb-primary orb-wide">
          <Play />
          运行实验
        </button>
        <small className={issue ? 'orb-warn' : ''}>
          {issue ||
            policies.length +
              ' 种策略 × ' +
              seeds.length +
              ' 个种子 · ' +
              policies.length * seeds.length +
              ' 次仿真'}
        </small>
      </fieldset>
    </form>
  )
}

const imports = {
  import: ['Mini 集群快照', 'v1 / v2 / v3 快照 JSON。导入的快照仅用于研究。'],
  o6: ['O6 设备历史', '设备历史接口返回的单页 JSON。需要本地采样记录及对应设备标识。'],
  storm: ['STORM 故障与负载', '选择演练归档内包含 run、load 和 events 的 evidence.json。'],
}
export function ImportDialog({
  close,
  submit,
  entries,
}: {
  close: () => void
  submit: (kind: keyof typeof imports, file: File, snapshotId?: string) => void
  entries: SnapshotEntry[]
}) {
  const [kind, choose] = useState<keyof typeof imports>('import')
  const [file, pick] = useState<File>()
  const [base, select] = useState('')
  const choices = entries.filter(
    (s) => s.version != null && (s.source === 'MINI' || s.source === 'FAKE_RUNTIME'),
  )
  return (
    <Dialog title="导入研究数据" close={close}>
      <label>
        文件来源
        <select
          value={kind}
          onChange={(e) => {
            choose(e.target.value as keyof typeof imports)
            pick(undefined)
          }}
        >
          {Object.entries(imports).map(([key, [title]]) => (
            <option value={key} key={key}>
              {title}
            </option>
          ))}
        </select>
      </label>
      <p>{imports[kind][1]}</p>
      {kind !== 'import' && (
        <label>
          叠加到集群快照
          <select value={base} onChange={(e) => select(e.target.value)}>
            <option value="">最近的 Mini / Fake 快照</option>
            {choices.map((s) => (
              <option key={s.id} value={s.id}>
                {captureName(s)}
              </option>
            ))}
          </select>
        </label>
      )}
      <input
        key={kind}
        type="file"
        accept=".json,application/json"
        aria-label="本地 JSON 文件"
        onChange={(e) => pick(e.target.files?.[0])}
      />
      <p>仅导入已获授权且脱敏的记录。单次请求含外层 JSON 上限 8 MiB，导入结果没有策略写入权限。</p>
      <footer>
        <button type="button" onClick={close}>
          取消
        </button>
        <button
          type="button"
          className="orb-primary"
          disabled={!file}
          onClick={() => file && submit(kind, file, kind !== 'import' && base ? base : undefined)}
        >
          校验并导入
        </button>
      </footer>
    </Dialog>
  )
}
