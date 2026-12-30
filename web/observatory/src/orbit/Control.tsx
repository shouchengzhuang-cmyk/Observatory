import { useState } from 'react'
import Teach from '../learn/Teach'
import {
  Activity,
  ArrowRight,
  ClipboardCheck,
  FileClock,
  GitCompareArrows,
  History,
  Power,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import {
  fmt,
  label,
  miniPolicy,
  pct,
  short,
  signed,
  stamp,
  type Capture,
  type Experiment,
  type Policy,
  type Replay,
  type Result,
  type Shadow,
  type Status,
} from './model'
import { Change, Dialog, metric, metricDefs, Pager } from './Shared'

const scopeName = (scope?: string) =>
  scope === 'project.global.batch.single-worker' ? '项目全局 · 单节点批任务' : (scope ?? '未验证')

export type Decision = {
  kind: 'apply' | 'rollback'
  id: string
  from: string
  to: string
  version: number
  scope: string
  digest: string
}

export function rollback(policy?: Policy | null): Decision | undefined {
  const row = policy?.history.find((h) => h.version === policy.version)
  if (!policy?.writable || !row?.experiment_id || !row.previous_policy) return
  return {
    kind: 'rollback',
    id: row.experiment_id,
    version: policy.version,
    from: policy.policy,
    to: row.previous_policy,
    scope: policy.scope,
    digest: row.snapshot_digest,
  }
}

export function Approval({
  decision,
  demo,
  approve,
  close,
}: {
  decision: Decision
  demo: boolean
  approve: () => void
  close: () => void
}) {
  const apply = decision.kind === 'apply'
  return (
    <Dialog title={apply ? '人工批准策略变更' : '恢复上一策略'} close={close}>
      <div className="orb-row orb-switch">
        <strong>
          {label(decision.from)} · v{decision.version}
        </strong>
        <ArrowRight />
        <strong>{label(decision.to)}</strong>
      </div>
      <p>
        {demo ? '隔离演示 · Fake Runtime' : '已连接的 Mini 项目'} · {scopeName(decision.scope)}
      </p>
      <p>仅影响后续批调度。运行中作业保留租约与资源，版本过期将拒绝变更。</p>
      <p>
        实验 <code>{decision.id}</code>
      </p>
      <small>
        快照摘要 <code>{decision.digest}</code>
      </small>
      <footer>
        <button type="button" autoFocus onClick={close}>
          取消
        </button>
        <button type="button" className={apply ? 'orb-primary' : 'orb-danger'} onClick={approve}>
          {apply ? '确认应用' : '确认回滚'}
        </button>
      </footer>
    </Dialog>
  )
}

export function PolicyHistory({
  policy,
  close,
  open,
}: {
  policy: Policy
  close: () => void
  open: (id: string) => void
}) {
  return (
    <Dialog title="Mini 策略审计" close={close}>
      <p>
        生效策略 {label(policy.policy)} · v{policy.version} · {scopeName(policy.scope)}
      </p>
      {!policy.history.length && <p>使用启动配置，尚无策略变更。</p>}
      {policy.history.map((h) => (
        <div className="orb-audit" key={h.version}>
          <div className="orb-title">
            <b>
              v{h.version} · {h.operation === 'rollback' ? '回滚' : '应用'}
            </b>
            <small>{stamp(h.created_at)}</small>
            <button type="button" onClick={() => open(h.experiment_id)}>
              查看实验 {short(h.experiment_id)}
            </button>
          </div>
          <p>
            {label(h.previous_policy)} → {label(h.policy)}
          </p>
          <small>
            请求 {h.request_id}
            <br />
            快照 {h.snapshot_digest}
          </small>
        </div>
      ))}
    </Dialog>
  )
}

function ShadowDiff({ shadow }: { shadow: Shadow }) {
  const [page, go] = useState(0)
  const differs = (d: Shadow['decisions'][number]) =>
    d.current_worker !== d.candidate_worker ||
    d.current_gpu_device_ids.length !== d.candidate_gpu_device_ids.length ||
    d.current_gpu_device_ids.some((id) => !d.candidate_gpu_device_ids.includes(id))
  const changed = shadow.decisions.filter(differs)
  return (
    <div className="orb-block">
      <div className="orb-title">
        <h2>
          <GitCompareArrows />
          影子决策
        </h2>
        <small>
          {changed.length} / {shadow.decisions.length} 个任务落点变化 · v{shadow.version}
        </small>
        <span className="orb-tag">SHADOW</span>
        <Pager page={page} size={8} total={shadow.decisions.length} name="影子" go={go} />
      </div>
      <p>在同一份控制面状态上逐任务独立试算，不占用资源。实际排队顺序和释放时刻会改变最终放置。</p>
      {!shadow.decisions.length ? (
        <p>当前没有符合条件的排队任务。</p>
      ) : (
        <div className="orb-table">
          <table>
            <thead>
              <tr>
                <th>任务</th>
                <th>当前策略</th>
                <th>候选 · {label(shadow.candidate)}</th>
                <th>差异</th>
              </tr>
            </thead>
            <tbody>
              {shadow.decisions.slice(page * 8, page * 8 + 8).map((d) => (
                <tr key={d.task_id}>
                  <th>{d.task_id}</th>
                  <td>
                    {d.current_worker ?? '无可用节点'}
                    <br />
                    <small>{d.current_gpu_device_ids.join(' / ')}</small>
                  </td>
                  <td>
                    {d.candidate_worker ?? '无可用节点'}
                    <br />
                    <small>{d.candidate_gpu_device_ids.join(' / ')}</small>
                  </td>
                  <td className={differs(d) ? 'orb-warn' : ''}>{differs(d) ? '变化' : '一致'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

const replayMetrics = ['mean_wait', 'p95_wait', 'mean_jct', 'makespan', 'throughput', 'utilization']
function Runtime({ runs, trial, seed }: { runs: Replay[]; trial: Experiment; seed: number }) {
  const baseline = runs[0],
    latest = runs.at(-1)!
  const same = runs.length > 1 && latest.workload_digest === baseline.workload_digest
  const sim = trial.result!.results.find(
    (r) => miniPolicy(r.policy) === latest.policy && r.seed === seed,
  )
  const previous = new Map(baseline.placements.map((p) => [p.id, p]))
  const predictions = new Map(sim?.jobs.map((j) => [j.queue_order, j]))
  const [page, go] = useState(0)
  return (
    <div className="orb-block">
      <div className="orb-title">
        <h2>
          <Activity />
          控制面复验
        </h2>
        <small>
          {latest.completed} / {latest.submitted} 任务完成 · 耗时 {fmt(latest.elapsed_seconds)} s
        </small>
        <span className="orb-tag">FAKE_RUNTIME</span>
      </div>
      <div className="orb-row">
        <span>
          {label(latest.policy)} · v{latest.version}
        </span>
        {same ? (
          <span className="orb-green">与基线负载摘要一致</span>
        ) : runs.length > 1 ? (
          <span className="orb-coral">负载不同，禁止直接比较</span>
        ) : (
          <span>已记录基线</span>
        )}
        <code title={latest.workload_digest}>{short(latest.workload_digest)}</code>
      </div>
      {latest.comparison && (
        <div className="orb-compare-note">
          <span>
            仿真落点匹配率 <b>{pct(latest.comparison.match_rate)}</b>
          </span>
          {same && (
            <>
              <span>
                相比基线平均等待 <b>{signed(latest.comparison.mean_wait_delta)} s</b>
              </span>
              <strong className={latest.comparison.regressed ? 'orb-coral' : 'orb-green'}>
                {latest.comparison.regressed ? '检测到退化，建议核查回滚条件' : '未触发退化条件'}
              </strong>
            </>
          )}
          {latest.comparison.notes.map((s, i) => (
            <p key={i}>{s}</p>
          ))}
        </div>
      )}
      <div className="orb-table">
        <table>
          <thead>
            <tr>
              <th>指标</th>
              <th>基线 v{baseline.version}</th>
              <th>本次 v{latest.version}</th>
              <th>相比基线</th>
              <th>仿真 · 种子 {seed}</th>
              <th>相比仿真</th>
            </tr>
          </thead>
          <tbody>
            {replayMetrics.map((key) => (
              <tr key={key}>
                <th>{metricDefs[key].name}</th>
                <td>{metric(key, baseline.metrics[key])}</td>
                <td>{metric(key, latest.metrics[key])}</td>
                <td>
                  {same ? (
                    <Change name={key} value={latest.metrics[key]} base={baseline.metrics[key]} />
                  ) : (
                    '—'
                  )}
                </td>
                <td>{metric(key, sim?.metrics[key])}</td>
                <td>
                  <Change name={key} value={latest.metrics[key]} base={sim?.metrics[key]} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        仿真用估计时长。复验由 Mini
        实际调度，设备和执行耗时由隔离运行时模拟。两者的差值包含调度开销与时间模型偏差。首次有效重放作为基线，后续测量保留独立记录。
      </p>
      <details>
        <summary>逐任务核对落点与等待</summary>
        <Pager page={page} go={go} total={latest.placements.length} size={10} name="复验" />
        <div className="orb-table">
          <table>
            <thead>
              <tr>
                <th>任务</th>
                <th>基线节点</th>
                <th>仿真节点</th>
                <th>实际节点</th>
                <th>等待 · s</th>
                <th>JCT · s</th>
              </tr>
            </thead>
            <tbody>
              {latest.placements.slice(page * 10, page * 10 + 10).map((task) => (
                <tr key={task.id}>
                  <th>{predictions.get(task.id)?.id ?? '队序 ' + task.id}</th>
                  <td>{same ? (previous.get(task.id)?.worker ?? '—') : '—'}</td>
                  <td>{predictions.get(task.id)?.nodes.join(', ') || '—'}</td>
                  <td
                    className={
                      same && previous.get(task.id)?.worker !== task.worker ? 'orb-warn' : ''
                    }
                  >
                    {task.worker ?? '—'}
                  </td>
                  <td>{fmt(task.wait)}</td>
                  <td>{fmt(task.jct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      {runs.length > 1 && (
        <details>
          <summary>全部重放记录 · {runs.length}</summary>
          <div className="orb-table">
            <table>
              <thead>
                <tr>
                  <th>版本</th>
                  <th>策略</th>
                  <th>负载摘要</th>
                  <th>完成</th>
                  <th>平均等待 · s</th>
                  <th>吞吐量</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r, i) => (
                  <tr key={i}>
                    <th>v{r.version}</th>
                    <td>{label(r.policy)}</td>
                    <td title={r.workload_digest}>{short(r.workload_digest)}</td>
                    <td>
                      {r.completed}/{r.submitted}
                    </td>
                    <td>{fmt(r.metrics.mean_wait)}</td>
                    <td>{fmt(r.metrics.throughput)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  )
}

function FaultComparison({ run, source }: { run: Experiment; source?: Capture }) {
  const index = run.actions.findLastIndex((a) => a.kind === 'fault')
  const action = run.actions[index]
  const fault = source ?? (action?.kind === 'fault' ? action.data : undefined)
  if (!fault?.impaired || !fault.recovered) return null
  const { impaired, recovered } = fault
  if (impaired.clock_retries || recovered.clock_retries) {
    return (
      <p role="alert" className="orb-coral">
        故障演练遇到时钟回拨，本次不比较耗时。请在时间稳定后重新演练。
      </p>
    )
  }
  if (
    impaired.workload_digest !== recovered.workload_digest ||
    impaired.version !== recovered.version
  ) {
    return (
      <p role="alert" className="orb-coral">
        故障和恢复记录的负载或版本不一致，无法比较。
      </p>
    )
  }
  const prior = run.actions
    .slice(0, index < 0 ? run.actions.length : index)
    .flatMap((a) => (a.kind === 'replay' ? [a.data] : []))
    .findLast(
      (r) =>
        !r.clock_retries &&
        r.version === impaired.version &&
        r.workload_digest === impaired.workload_digest,
    )
  return (
    <div className="orb-block">
      <div className="orb-title">
        <h2>
          <Power />
          故障与恢复
        </h2>
        <small>
          同一负载 · {short(impaired.workload_digest)} · {label(impaired.policy)} v
          {impaired.version}
        </small>
        <span className="orb-tag">FAKE_RUNTIME</span>
      </div>
      <div className="orb-table">
        <table>
          <thead>
            <tr>
              <th>指标</th>
              <th>故障前</th>
              <th>节点离线</th>
              <th>节点恢复</th>
              <th>恢复后相比离线</th>
            </tr>
          </thead>
          <tbody>
            {replayMetrics.map((k) => (
              <tr key={k}>
                <th>{metricDefs[k].name}</th>
                <td>{metric(k, prior?.metrics[k])}</td>
                <td>{metric(k, impaired.metrics[k])}</td>
                <td>{metric(k, recovered.metrics[k])}</td>
                <td>
                  <Change name={k} value={recovered.metrics[k]} base={impaired.metrics[k]} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!prior && <small>未找到故障前同版本同负载记录。</small>}
      {fault.events?.length ? (
        <details>
          <summary>故障事件 · {fault.events.length}</summary>
          <pre>{JSON.stringify(fault.events, null, 2)}</pre>
        </details>
      ) : null}
    </div>
  )
}

const actionName: Record<string, string> = {
  preview: '预演',
  shadow: '影子比较',
  replay: '负载重放',
  apply: '变更策略',
  rollback: '回滚',
  fault: '节点故障',
}
export default function Control({
  run,
  selected,
  status,
  capture,
  busy,
  perform,
  review,
  fault,
  showFault,
  faultSample,
  choose,
  collect,
}: {
  run: Experiment
  selected: Result
  status: Status
  capture?: Capture
  busy: boolean
  perform: (kind: 'preview' | 'shadow' | 'replay') => void
  review: (d: Decision) => void
  fault: () => void
  showFault: (s: Capture) => void
  faultSample?: Capture
  choose: (name: string) => void
  collect: () => void
}) {
  const live = status.policy
  const demo = status.mode === 'demo'
  const target = miniPolicy(selected.policy)
  const exact = selected.mapping_fidelity === 'exact_mini_batch'
  const version = capture?.snapshot.policy?.version
  const attempts = run.actions.flatMap((a) => (a.kind === 'replay' ? [a.data] : []))
  const replays = attempts.filter((r) => !r.clock_retries)
  const preview = run.actions
    .flatMap((a) => (a.kind === 'preview' && a.data.candidate === target ? [a.data] : []))
    .at(-1)
  const shadow = run.actions
    .flatMap((a) => (a.kind === 'shadow' && a.data.candidate === target ? [a.data] : []))
    .at(-1)
  const last = run.actions.findLast((a) => a.kind === 'apply' || a.kind === 'rollback')
  const changed = last?.kind === 'apply'
  const rolled = last?.kind === 'rollback'
  const perturbed = (run.request.params.jitter ?? 0) > 0
  const latestFault = run.actions.at(-1)?.kind === 'fault'
  const scope = preview?.scope ?? live?.scope
  const recorded = replays.length > 0
  const allowed =
    !perturbed &&
    !!live?.writable &&
    !!capture?.online &&
    version === live.version &&
    exact &&
    !!status.mini &&
    run.applicable.includes(selected.policy) &&
    !last
  const ready =
    allowed &&
    !!preview &&
    preview.version === live?.version &&
    !!shadow &&
    shadow.version === live?.version &&
    (!demo || recorded)
  const note =
    perturbed && capture?.online
      ? '时长扰动改变了原始负载。请将扰动设为 0，重新运行实验后再验证。'
      : !exact || !capture?.online
        ? '此来源只支持研究。策略应用要求从同一 Mini 项目在线采集的快照。'
        : !status.mini || !live
          ? 'Mini 未连接，暂时无法核对生效版本。'
          : !live.writable
            ? '当前账号或调度模式不能修改策略。'
            : last
              ? '本实验已有变更记录。可继续复验，新一轮变更请重新采集快照。'
              : live.version !== version
                ? '快照中的策略版本已过期，请重新采集。'
                : target === live.policy
                  ? '当前选择就是生效策略。'
                  : !allowed
                    ? '当前策略未满足服务端的映射或硬约束条件。'
                    : !recorded && demo
                      ? '先记录当前策略的实际调度基线，再进行变更预演。'
                      : !preview
                        ? '先查看变更范围和版本差异。'
                        : !shadow
                          ? '请在同一批待调度任务上比较影子决策。'
                          : ready
                            ? '已完成预演和影子比较，请核对下方决策后再批准。'
                            : '预演或影子版本已失效，请刷新状态。'
  return (
    <>
      <div className="orb-block">
        <div className="orb-title">
          <h2>
            <ShieldCheck />
            受控策略变更
          </h2>
          <small>{demo ? '隔离演示' : '已连接项目'}</small>
          <span className="orb-tag">{exact ? 'Mini 单机映射' : '仅研究'}</span>
        </div>
        <div className="orb-policy">
          <div>
            <small>{last ? '变更前' : '当前生效'}</small>
            <strong>
              {last
                ? label(last.data.previous_policy) + ' · v' + (last.data.version - 1)
                : live
                  ? label(live.policy) + ' · v' + live.version
                  : '未连接'}
            </strong>
          </div>
          <ArrowRight />
          <div>
            <small>{rolled ? '回滚后' : last ? '应用后' : '选择的候选'}</small>
            <strong>
              {last ? label(last.data.policy) + ' · v' + last.data.version : label(selected.policy)}
            </strong>
          </div>
          <div>
            <small>作用范围</small>
            <b title={scope}>{scopeName(scope)}</b>
          </div>
        </div>
        <p>{note}</p>
        {!last &&
          !allowed &&
          run.applicable
            .filter((p) => p !== selected.policy)
            .map((p) => (
              <button key={p} type="button" onClick={() => choose(p)}>
                选择 {label(p)}
              </button>
            ))}
        {(allowed || last || recorded) && (
          <div className="orb-row orb-actions">
            {demo && (
              <button
                type="button"
                className={
                  !recorded || replays.at(-1)?.version !== live?.version ? 'orb-primary' : ''
                }
                disabled={busy || !status.mini || !capture?.online || (!last && !allowed)}
                onClick={() => perform('replay')}
              >
                <History />
                {rolled
                  ? '回滚后复验'
                  : changed
                    ? '同负载复验'
                    : recorded
                      ? '复测基线'
                      : '记录基线'}
              </button>
            )}
            {!last && (
              <>
                <button
                  type="button"
                  disabled={busy || !allowed || (demo && !recorded)}
                  className={!preview && (recorded || !demo) ? 'orb-primary' : ''}
                  onClick={() => perform('preview')}
                >
                  变更预演
                </button>
                <button
                  type="button"
                  disabled={busy || !allowed || !preview || preview.version !== live?.version}
                  className={preview && !shadow ? 'orb-primary' : ''}
                  onClick={() => perform('shadow')}
                >
                  影子比较
                </button>
                <button
                  type="button"
                  disabled={busy || !ready}
                  className={ready ? 'orb-primary' : ''}
                  onClick={() =>
                    ready &&
                    live &&
                    review({
                      kind: 'apply',
                      id: run.id,
                      from: live.policy,
                      to: target,
                      version: live.version,
                      scope: preview!.scope,
                      digest: capture?.snapshot.digest ?? '',
                    })
                  }
                >
                  <ClipboardCheck />
                  应用策略
                </button>
              </>
            )}
            {!demo && last && (
              <button type="button" disabled={busy || !status.mini} onClick={collect}>
                再次采集与对照
              </button>
            )}
            {demo && (
              <button
                type="button"
                className="orb-danger"
                disabled={busy || !status.mini}
                onClick={fault}
              >
                <Power />
                节点故障演练
              </button>
            )}
          </div>
        )}
        {preview && !last && (
          <div className="orb-row orb-diff">
            <b>预演 v{preview.version}</b>
            <code>− {preview.current}</code>
            <code>+ {preview.candidate}</code>
            <small>仅影响后续符合条件的批任务，已运行任务保持原有租约。</small>
          </div>
        )}
        {run.rating?.recommended !== selected.policy && !last && allowed && (
          <p className="orb-warn">
            <TriangleAlert />
            所选候选与推荐结果不同，请确认比较中的收益和代价。
          </p>
        )}
        {faultSample && latestFault && (
          <div className="orb-alert">
            <div>
              <b>节点故障快照 {short(faultSample.id)}</b>
              <p>已记录故障时的资源状态。可打开该快照，与故障前快照比较并重新仿真。</p>
            </div>
            <button type="button" onClick={() => showFault(faultSample)}>
              查看故障快照
            </button>
          </div>
        )}
      </div>
      {shadow && !last && <ShadowDiff shadow={shadow} />}
      {attempts.length > replays.length && (
        <p role="alert" className="orb-coral">
          时钟回拨影响了 {attempts.length - replays.length} 次重放。原始数据保留在操作记录中，
          已从基线和性能比较中排除。请核对有效批次，必要时重新测量。
        </p>
      )}
      {latestFault && <FaultComparison run={run} source={faultSample} />}
      {recorded && (
        <Runtime key={replays.length} runs={replays} trial={run} seed={run.request.seeds[0]} />
      )}
      {!latestFault && <FaultComparison run={run} source={faultSample} />}
      {shadow && last && <ShadowDiff shadow={shadow} />}
      <div className="orb-block">
        <div className="orb-title">
          <h2>
            <FileClock />
            操作记录
          </h2>
          <small>实验 {run.id}</small>
        </div>
        {!run.actions.length && <p>本实验尚无控制面操作。</p>}
        <div className="orb-records">
          {[...run.actions].reverse().map((a, i) => (
            <details key={a.created_at + i}>
              <summary>
                {stamp(a.created_at)} · {actionName[a.kind] ?? a.kind}
              </summary>
              <Teach
                label="讲解操作"
                source={{ mode: 'control', actions: run.actions, id: run.id, index: run.actions.length - 1 - i }}
              />
              <pre>{JSON.stringify(a.data, null, 2)}</pre>
            </details>
          ))}
        </div>
      </div>
    </>
  )
}
