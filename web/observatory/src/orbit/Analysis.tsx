import { useState } from 'react'
import Teach from '../learn/Teach'
import {
  ChartNoAxesCombined,
  CircleCheck,
  Flag,
  Scale,
  SlidersHorizontal,
  Users,
} from 'lucide-react'
import {
  fmt,
  label,
  numeric,
  pct,
  short,
  signed,
  sources,
  type Experiment,
  type Options,
  type Rating,
  type Result,
} from './model'
import { Change, metric, metricDefs, Pager } from './Shared'

const goals = {
  latency: '低延迟优先',
  throughput: '吞吐优先',
  fairness: '公平性优先',
  utilization: '利用率优先',
  custom: '自定义权重',
}
const criteria = ['throughput', 'p95_wait', 'jain_fairness', 'utilization']
const limits = {
  max_sla: '最高 SLA 违约率',
  min_fairness: '最低公平指数',
  max_p95: 'P95 上限 · s',
}
const reasonNames: Record<string, string> = {
  incomplete_placement: '任务未全部安置',
  no_comparable_weighted_metrics: '缺少可比较的加权指标',
  cross_group_seed_mismatch: '种子或对应场景不一致',
  inconsistent_repeated_scenario: '同一输入的重复运行结果不一致',
  missing_mandatory_metric: '缺少必要指标',
  missing_metric_for_max_p95: '缺少 P95 读数',
  missing_sla_for_explicit_max_sla: '缺少 SLA 数据',
  missing_fairness_for_explicit_min_fairness: '缺少公平指数',
  zero_submitted_tasks: '未提交作业',
  constraint_min_completion: '完成率低于下限',
  constraint_max_p95: 'P95 超过上限',
  constraint_max_sla: 'SLA 违约率超过上限',
  constraint_min_fairness: '公平指数低于下限',
  default_severe_sla_violation: 'SLA 违约率过高',
  default_severe_sla_regression: 'SLA 违约率增幅过大',
  default_severe_fairness_floor: '公平指数过低',
  default_severe_fairness_drop: '公平性降幅过大',
}

function Explanation({ reasons }: { reasons: string[] }) {
  const groups = new Set(
    reasons.map((reason) => reasonNames[reason.split(/[: ]/)[0]] ?? '未通过校验'),
  )
  return (
    <>
      {Array.from(groups).join('、')}
      <details>
        <summary>逐样本记录 · {reasons.length} 项</summary>
        <pre>{reasons.join('\n')}</pre>
      </details>
    </>
  )
}

function ImpactSummary({ candidate }: { candidate: Rating['ranking'][number] }) {
  const impact = candidate.task_impact
  const effects = candidate.vs_baseline
  if (!effects) return null
  return (
    <div className="orb-impact">
      {(['gains', 'costs'] as const).map((key) => (
        <span key={key}>
          <b>{key === 'gains' ? '收益' : '代价'}</b>
          {!effects[key].length && '未观察到'}
          {effects[key].slice(0, 2).map((item) => (
            <span key={item.metric}>
              {metricDefs[item.metric]?.name.split(' ·')[0] ?? item.metric}{' '}
              <Change name={item.metric} value={item.candidate} base={item.baseline} />
              {metricDefs[item.metric]?.name.endsWith('· s')
                ? ' s'
                : item.metric === 'throughput'
                  ? ' 作业/s'
                  : ''}
            </span>
          ))}
          {effects[key].length > 2 && <small>等 {effects[key].length} 项</small>}
        </span>
      ))}
      {impact?.job_level_available && (
        <span>
          <b>任务</b>
          {impact.compared_jobs} 个可比任务中，{impact.wait_improved_jobs} 个等待缩短，
          {impact.wait_regressed_jobs} 个等待增加
          {!!impact.max_wait_increase && '，最长增加 ' + fmt(impact.max_wait_increase) + ' s'}。
        </span>
      )}
    </div>
  )
}

function Weights({
  rating,
  options,
  evaluate,
  busy,
}: {
  rating?: Rating | null
  options?: Options
  evaluate: (options: Options) => void
  busy: boolean
}) {
  const [goal, choose] = useState(rating?.goal ?? options?.goal ?? 'latency')
  const [weights, update] = useState<Record<string, number>>(
    options?.weights ?? rating?.weights ?? Object.fromEntries(criteria.map((k) => [k, 1])),
  )
  const [constraints, setConstraints] = useState<Record<string, number | null>>(
    rating?.constraints?.requested ?? options?.constraints ?? {},
  )
  const invalid = goal === 'custom' && !criteria.some((key) => (weights[key] ?? 0) > 0)
  return (
    <form
      className="orb-weights"
      onSubmit={(e) => {
        e.preventDefault()
        if (!busy && !invalid)
          evaluate({
            goal,
            weights: goal === 'custom' ? weights : undefined,
            constraints: Object.fromEntries(
              Object.entries(constraints).filter((entry): entry is [string, number] =>
                numeric(entry[1]),
              ),
            ),
          })
      }}
    >
      <div className="orb-row">
        <label>
          评价目标
          <select value={goal} onChange={(e) => choose(e.target.value as Options['goal'])}>
            {Object.entries(goals).map(([key, title]) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={busy || invalid}>
          <SlidersHorizontal />
          重新评价
        </button>
        {invalid && <small className="orb-warn">至少一项权重须大于零</small>}
      </div>
      {goal === 'custom' && (
        <div className="orb-quad">
          {criteria.map((key) => (
            <label key={key}>
              {metricDefs[key].name.split(' ·')[0]}权重
              <input
                type="number"
                step="any"
                min="0"
                required
                value={weights[key] ?? 0}
                onChange={(e) => update({ ...weights, [key]: +e.target.value })}
              />
            </label>
          ))}
        </div>
      )}
      <details>
        <summary>硬约束与生效门槛</summary>
        <div className="orb-quad">
          {Object.entries(limits).map(([key, name]) => {
            const current = rating?.constraints?.effective?.[key]
            return (
              <label key={key}>
                {name}
                <input
                  type="number"
                  min="0"
                  max={key === 'max_p95' ? undefined : 1}
                  step="any"
                  value={constraints[key] ?? ''}
                  placeholder={numeric(current) ? '当前 ' + fmt(current) : '默认'}
                  onChange={(e) =>
                    setConstraints({
                      ...constraints,
                      [key]: e.target.value === '' ? null : +e.target.value,
                    })
                  }
                />
              </label>
            )
          })}
          <label>
            完成率要求
            <input type="text" value="100% · 固定" readOnly />
          </label>
        </div>
        <small>比率按 0–1 填写，留空采用默认值。所有样本均须完成全部任务并通过硬约束。</small>
        {rating?.boundaries?.single_tenant && (
          <p>样本只有一个租户，公平性不参与评分。明确设置的公平门槛仍会生效。</p>
        )}
        {rating?.boundaries?.sla_available === false && (
          <p>输入缺少 SLA 数据。指定违约率上限后，无法核验的策略会被排除。</p>
        )}
      </details>
    </form>
  )
}

function Plot({
  rating,
  selected,
  choose,
}: {
  rating: Rating
  selected: string
  choose: (s: string) => void
}) {
  const [x, axisX] = useState('p95_wait')
  const [y, axisY] = useState('throughput')
  const points = rating.ranking.flatMap((p, index) => {
    const a = p.metrics[x],
      b = p.metrics[y]
    return numeric(a) && numeric(b)
      ? [
          {
            x: a,
            y: b,
            index: index + 1,
            policy: p.policy,
            eligible: p.eligible,
          },
        ]
      : []
  })
  const xmax = Math.max(...points.map((p) => p.x), 0) || 1
  const ymax = Math.max(...points.map((p) => p.y), 0) || 1
  const focus = points.find((p) => p.policy === selected)
  const grouped = new Map<string, typeof points>()
  for (const point of points) {
    const key = point.x + '-' + point.y
    grouped.set(key, [...(grouped.get(key) ?? []), point])
  }
  const options = criteria.map((key) => (
    <option key={key} value={key}>
      {metricDefs[key].name}
    </option>
  ))
  return (
    <div className="orb-plot">
      <div className="orb-title">
        <h3>多目标权衡</h3>
        <select
          aria-label="纵轴指标"
          value={y}
          onChange={(e) => {
            if (e.target.value === x) axisX(y)
            axisY(e.target.value)
          }}
        >
          {options}
        </select>
      </div>
      {!points.length ? (
        <p>当前组合缺少完整读数，请选择其他指标。</p>
      ) : (
        <div className="orb-axis">
          <small className="orb-ymax">{metric(y, ymax)}</small>
          <small className="orb-zero">0</small>
          <small className="orb-xmax">{metric(x, xmax)}</small>
          {Array.from(grouped.entries()).map(([key, group]) => (
            <div
              key={key}
              className="orb-dots"
              style={{
                left: (100 * group[0].x) / xmax + '%',
                bottom: (100 * group[0].y) / ymax + '%',
              }}
            >
              {group.map((point) => (
                <button
                  key={point.policy}
                  type="button"
                  aria-pressed={selected === point.policy}
                  data-eligible={point.eligible}
                  title={
                    label(point.policy) + ' · ' + metric(x, point.x) + ' / ' + metric(y, point.y)
                  }
                  aria-label={'在权衡图选择' + label(point.policy)}
                  onClick={() => choose(point.policy)}
                >
                  {point.index}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      <div className="orb-title">
        <small>
          {focus
            ? '第 ' + focus.index + ' 名 · (' + metric(x, focus.x) + ', ' + metric(y, focus.y) + ')'
            : '点号对应排名'}
        </small>
        <select
          aria-label="横轴指标"
          value={x}
          onChange={(e) => {
            if (e.target.value === y) axisY(x)
            axisX(e.target.value)
          }}
        >
          {options}
        </select>
      </div>
    </div>
  )
}

function Samples({
  samples,
  policy,
  baseline,
  stability,
}: {
  samples: Result[]
  policy: string
  baseline: string
  stability?: Rating['ranking'][number]['stability']
}) {
  const rows = samples.filter((r) => r.policy === policy)
  const seen = new Set<string>()
  const pairs = rows.map((r) => {
    const b = samples.find(
      (other) =>
        other.policy === baseline &&
        other.seed === r.seed &&
        other.scenario_digest === r.scenario_digest,
    )
    const duplicate = seen.has(r.scenario_digest)
    seen.add(r.scenario_digest)
    return { r, b, duplicate }
  })
  const changes = pairs.flatMap(({ r, b, duplicate }) => {
    const a = r.metrics.p95_wait,
      base = b?.metrics.p95_wait
    return !duplicate && numeric(a) && numeric(base) ? [a - base] : []
  })
  return (
    <details>
      <summary>
        重复实验与稳定性 · {seen.size} 份不同输入 / {rows.length} 次运行
      </summary>
      {stability && stability.paired_scenarios > 1 && (
        <p>
          综合分与基线配对比较 · 胜 {stability.win_scenarios}，平 {stability.tie_scenarios}，负{' '}
          {stability.loss_scenarios}。得分标准差 {fmt(stability.score_std, 4)}。
        </p>
      )}
      <p>
        {changes.length > 1
          ? '相对基线，P95 等待差值范围为 ' +
            signed(Math.min(...changes)) +
            ' 至 ' +
            signed(Math.max(...changes)) +
            ' 秒；其中 ' +
            changes.filter((n) => n < 0).length +
            ' 份输入的 P95 降低。'
          : '可比较的独立样本不足，当前结论只描述所选输入。'}
      </p>
      <div className="orb-table">
        <table>
          <thead>
            <tr>
              <th>种子</th>
              <th>场景摘要</th>
              <th>吞吐量</th>
              <th>P95 等待 · s</th>
              <th>Δ P95 · s</th>
              <th>公平指数</th>
              <th>利用率</th>
            </tr>
          </thead>
          <tbody>
            {pairs.map(({ r, b, duplicate }) => (
              <tr key={r.seed}>
                <th>{r.seed}</th>
                <td title={r.scenario_digest}>
                  {short(r.scenario_digest)}
                  {duplicate ? ' · 复算' : ''}
                </td>
                <td>{fmt(r.metrics.throughput)}</td>
                <td>{fmt(r.metrics.p95_wait)}</td>
                <td>
                  <Change name="p95_wait" value={r.metrics.p95_wait} base={b?.metrics.p95_wait} />
                </td>
                <td>{fmt(r.metrics.jain_fairness)}</td>
                <td>{pct(r.metrics.utilization)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

function Tenants({ current, baseline }: { current: Result; baseline?: Result }) {
  const [page, go] = useState(0)
  return (
    <div className="orb-block">
      <div className="orb-title">
        <h2>
          <Users />
          租户影响
        </h2>
        <small>
          {label(current.policy)} · 种子 {current.seed}
        </small>
        <Pager page={page} go={go} name="租户" total={current.tenants.length} size={8} />
      </div>
      {!current.tenants.length ? (
        <p>该来源未提供租户信息。</p>
      ) : (
        <>
          <div className="orb-table">
            <table>
              <thead>
                <tr>
                  <th>租户</th>
                  <th>完成 / 提交</th>
                  <th>完成率</th>
                  <th>平均等待 · s</th>
                  <th>与基线差值 · s</th>
                </tr>
              </thead>
              <tbody>
                {current.tenants.slice(page * 8, page * 8 + 8).map((t) => (
                  <tr key={t.id}>
                    <th>{t.id}</th>
                    <td>
                      {t.completed} / {t.submitted}
                    </td>
                    <td>{t.submitted ? pct(t.completed / t.submitted) : '—'}</td>
                    <td>{fmt(t.mean_wait)}</td>
                    <td>
                      <Change
                        name="mean_wait"
                        value={t.mean_wait}
                        base={baseline?.tenants.find((b) => b.id === t.id)?.mean_wait}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <small>
            {current.tenants.length === 1
              ? '仅一个租户，Jain 指数无法区分策略间的公平性。'
              : 'Jain 指数按各租户的需求完成率与延迟效率综合计算。缺失项显示为 —。'}
          </small>
        </>
      )}
    </div>
  )
}

export default function Analysis({
  run,
  current,
  choose,
  evaluate,
  busy,
  inspect,
  verify,
}: {
  run: Experiment
  current: Result
  choose: (p: string) => void
  evaluate: (options: Options) => void
  busy: boolean
  inspect: () => void
  verify: () => void
}) {
  const { rating } = run
  const samples = run.result!.results
  const focus = rating?.ranking.find((p) => p.policy === current.policy)
  const baseline = rating?.ranking.find((p) => p.policy === run.baseline)
  const base = samples.find(
    (r) =>
      r.policy === run.baseline &&
      r.seed === current.seed &&
      r.scenario_digest === current.scenario_digest,
  )
  const selected = focus?.metrics ?? current.metrics
  const reference = focus ? baseline?.metrics : base?.metrics
  const allowed = run.applicable.includes(current.policy)
  const applied = run.actions.some((a) => a.kind === 'apply')
  const recommendation = rating?.ranking.find((p) => p.policy === rating.recommended)
  const n = new Set(
    samples.filter((s) => s.policy === current.policy).map((s) => s.scenario_digest),
  ).size
  return (
    <>
      <div className="orb-block">
        <div className="orb-title">
          <h2>
            <Scale />
            策略评价
          </h2>
          <small>
            {sources[run.request.source]} · {n} 份不同输入 · {current.jobs.length} 个作业 / 轮
          </small>
          <span className="orb-tag">SIMULATED</span>
        </div>
        {applied ? (
          <p>
            该实验已用于策略变更，评分记录已锁定。需要重新评价时，可在执行日志下按原参数重新运行。
          </p>
        ) : (
          <Weights rating={rating} options={run.request.options} evaluate={evaluate} busy={busy} />
        )}
        <div className="orb-rationale" data-recommended={!!rating?.recommended}>
          <div>
            <h2>
              {rating?.recommended ? <CircleCheck /> : <Flag />}
              {rating?.recommended
                ? (rating.recommended === run.baseline ? '建议保留基线 · ' : '推荐 · ') +
                  label(rating.recommended)
                : '暂无可推荐策略'}
            </h2>
            <p>
              基线 {label(run.baseline)} ·{' '}
              {goals[rating?.goal ?? run.request.options?.goal ?? 'latency']} ·
              {rating?.recommended
                ? ' 结论限本批输入，切换前须经控制面验证。'
                : ' 请检查硬约束、数据完整性和排除原因。'}
            </p>
          </div>
          <button type="button" className="orb-accent" onClick={verify}>
            查看验证条件
          </button>
        </div>
        {recommendation && recommendation.policy !== run.baseline && (
          <ImpactSummary candidate={recommendation} />
        )}
        {rating && (
          <div className="orb-ranking">
            <div>
              <div className="orb-table">
                <table aria-label="策略排名">
                  <thead>
                    <tr>
                      <th>排名与策略</th>
                      <th>综合分</th>
                      <th>硬约束</th>
                      <th>Pareto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rating.ranking.map((p, i) => (
                      <tr key={p.policy} data-selected={current.policy === p.policy}>
                        <td>
                          <button
                            type="button"
                            aria-pressed={current.policy === p.policy}
                            title={p.policy}
                            onClick={() => choose(p.policy)}
                          >
                            <span>{i + 1}</span>
                            {label(p.policy)}
                            {p.policy === run.baseline ? ' · 基线' : ''}
                          </button>
                        </td>
                        <td>{fmt(p.score, 4)}</td>
                        <td className={p.eligible ? 'orb-green' : 'orb-coral'}>
                          {p.eligible ? '通过' : '排除'}
                        </td>
                        <td>{rating.pareto.includes(p.policy) ? '前沿' : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>前沿策略在多个指标间各有取舍。权衡图只投影两个指标，点击点号切换策略。</p>
              {rating.ranking.length > 0 && (
                <Teach label="解读排名" source={{ mode: 'rating', rating, id: run.id }} />
              )}
              {rating.ranking.some((p) => p.reasons.length > 0) && (
                <details open={!rating.recommended}>
                  <summary>排除原因与约束说明</summary>
                  {rating.ranking
                    .filter((p) => p.reasons.length > 0)
                    .map((p) => (
                      <div key={p.policy}>
                        <b>{label(p.policy)}</b> · <Explanation reasons={p.reasons} />
                      </div>
                    ))}
                </details>
              )}
            </div>
            <Plot rating={rating} selected={current.policy} choose={choose} />
          </div>
        )}
      </div>
      <div className="orb-block">
        <div className="orb-title">
          <h2>
            <ChartNoAxesCombined />
            {label(current.policy)} · 相比基线
          </h2>
          <small>
            {applied
              ? '已保留应用时的评价依据'
              : allowed
                ? '符合仿真条件，进入验证后核对权限与版本'
                : current.mapping_fidelity === 'exact_mini_batch'
                  ? current.policy === run.baseline
                    ? '本次比较基线'
                    : '可模拟 Mini，当前实验没有应用资格'
                  : '仅仿真'}
          </small>
          <button type="button" onClick={inspect}>
            查看任务差异
          </button>
        </div>
        <div className="orb-stats">
          {criteria.map((key) => (
            <div key={key}>
              <small>{metricDefs[key].name}</small>
              <strong>{metric(key, selected[key])}</strong>
              <Change name={key} value={selected[key]} base={reference?.[key]} />
            </div>
          ))}
        </div>
        <small>
          {focus ? '以上为去重汇总值' : '以上为当前种子的读数'} ·
          绿色表示改善，橙红色表示代价。缺失项不计作零。
        </small>
        <details>
          <summary>指标明细与评分贡献</summary>
          <div className="orb-table">
            <table>
              <thead>
                <tr>
                  <th>指标</th>
                  <th>基线</th>
                  <th>所选策略</th>
                  <th>差值</th>
                  <th>权重</th>
                  <th>得分贡献</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(metricDefs).map(([key, d]) => (
                  <tr key={key}>
                    <th>{d.name}</th>
                    <td>{metric(key, reference?.[key])}</td>
                    <td>{metric(key, selected[key])}</td>
                    <td>
                      <Change name={key} value={selected[key]} base={reference?.[key]} />
                    </td>
                    <td>{pct(rating?.weights?.[key])}</td>
                    <td>{fmt(focus?.metric_contributions?.[key], 4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            JCT
            包含排队时间。利用率按占用卡时计算。碎片率衡量节点内卡数量的分散，显存浪费率衡量已占卡上未请求的显存。恢复开销包括检查点与重启耗时。
          </p>
        </details>
        <Samples
          samples={samples}
          policy={current.policy}
          baseline={run.baseline}
          stability={focus?.stability}
        />
        <details>
          <summary>研究边界与来源</summary>
          <p>
            Scheduler Lab {run.result!.manifest.engine_version} · {run.result!.contract_version} ·{' '}
            {current.mapping_fidelity}
          </p>
          <p>
            输入摘要 <code>{run.result!.manifest.input_digest}</code>
          </p>
          <ul>
            {run.result!.limitations.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
        </details>
      </div>
      <Tenants key={current.policy + '-' + current.seed} current={current} baseline={base} />
    </>
  )
}
