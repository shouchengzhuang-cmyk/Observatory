import {
  eventName,
  fmt,
  numeric,
  pct,
  type Action,
  type Rating,
  type Replay,
  type Result,
} from '../orbit/model.ts'
import { keyText, miniKey, miniRule, refusal, type Guide, type Step } from './guide.ts'

type TraceRun = Pick<
  Result,
  'trace' | 'jobs' | 'policy' | 'mapping_fidelity' | 'seed' | 'scenario_digest'
>

export function orbitGuide(current: TraceRun, origin: string, index = 0): Guide {
  const jobs = new Map(current.jobs.map((job) => [job.id, job]))
  const batch = current.policy === 'mini-spread' || current.policy === 'mini-binpack'
  const first = current.trace.findIndex((e) => e.event === 'JOB_START')
  return {
    name: 'ORBIT 轨迹',
    origin: 'Lab 仿真 · ' + current.policy + ' · 种子 ' + current.seed,
    policy: current.policy,
    count: current.trace.length,
    start: index,
    jump: first >= 0 ? first : undefined,
    jumpName: '首次启动',
    evidence:
      origin +
      ' · SIMULATED · ' +
      current.mapping_fidelity +
      ' · scenario_digest ' +
      current.scenario_digest +
      '。原始 trace 按数组顺序播放。',
    step(i) {
      const e = current.trace[i]
      const job = jobs.get(e.job_id ?? '')
      const placed = e.event === 'JOB_START'
      const rejected = e.event === 'JOB_REJECT'
      const completed = e.event === 'JOB_COMPLETE'
      const arrived = e.event === 'JOB_ARRIVAL'
      const reason = e.rejected ?? (batch && (placed || rejected) ? job?.rejected : undefined)
      const rows = Object.entries(reason ?? {}).map(([id, why]) => [id, refusal(why)])
      const originNote =
        e.reason ||
        (arrived ? '这条到达事件没有选机结果。' : completed ? '任务到达终点。' : '原因未记录。')
      const devices = e.gpu_device_ids?.length ? e.gpu_device_ids.join('、') : '未记录设备编号'
      const summary = job
        ? '需求 ' +
          job.gpu_count +
          ' 卡' +
          (job.queue_order != null ? ' · 队序 ' + job.queue_order : '')
        : '未提供对应任务信息'
      const decision = batch && placed
      return {
        basis: '仿真记录',
        stamp: '仿真 ' + fmt(e.time) + ' s · ' + e.event,
        title: eventName(e.event) + ' · ' + (e.job_id ?? (e.nodes.join('、') || '集群')),
        detail: summary + ' · ' + originNote,
        boards: [
          {
            name: current.policy + ' · ' + current.mapping_fidelity,
            result: e.nodes.length ? e.nodes.join('、') + ' · ' + devices : '此事件没有记录落点',
            formula: decision
              ? '获选键 ' + miniKey(current.policy.slice(5)) + ' = ' + keyText(job?.score)
              : undefined,
            note:
              placed && numeric(job?.wait)
                ? '首次启动前等待 ' + fmt(job.wait) + ' 秒'
                : completed && numeric(job?.jct)
                  ? 'JCT ' + fmt(job.jct) + ' 秒'
                  : undefined,
            headers: rows.length ? ['记录中的节点', '首个拒因'] : undefined,
            rows,
          },
        ],
        rule: batch
          ? placed
            ? '仿真在一台节点上预留资源并安排完成事件。' + miniRule
            : arrived
              ? '任务先进入待选集合。仿真在同一时刻先处理完成，再接纳到达，之后按队列顺序尝试放置。'
              : completed
                ? '仿真归还本次持有的 CPU、内存、槽位和设备，再尝试仍然等待的任务。'
                : rejected
                  ? '仿真已经没有后续到达或完成事件，仍无可行节点。中间尝试次数没有记录。'
                  : '仅能确认上方记录的动作，未从动作名推断资源变化。'
          : '按当前场景和策略读取节点与设备字段。跨节点、抢占和恢复要看具体场景。缺少精确映射或可识别的策略名时，无法套用 Mini 单机排序键。',
        example: '假如把到达当成开始，同一秒内仍在等待资源的任务会被提前计入占用。',
        question: '能从这一条记录还原所有候选的排名吗？',
        answer: batch
          ? '不能。这里可能有最终获选分数和末次尝试的拒因。每次等待的候选表没有保留。'
          : '不能。原生轨迹记录事件，具体选机过程还取决于对应的研究策略。',
        limit: batch
          ? '每个任务的 rejected 可能被后来的尝试覆盖。仅展示当前记录能证实的分值和设备。' +
            (current.mapping_fidelity === 'exact_mini_batch'
              ? 'exact_mini_batch 限于放置语义，执行时间仍为模拟值。'
              : '此研究输入未获得精确映射标记，不可据此申请应用策略。')
          : '仅供仿真研究。原生策略的同名字段并不授予 Mini 策略写入权。',
        terms: ['Snapshot', 'Queue', 'Worker', 'JCT', ...(batch ? ['Tuple', 'Dominant'] : [])],
        refs: batch ? ['batch', 'rank', 'choose'] : ['native'],
      }
    },
  }
}

export function ratingGuide(rating: Rating, id: string): Guide {
  return {
    name: '策略排名',
    origin: 'ORBIT · 跨样本评价',
    evidence: '实验 ' + id + ' · 目标 ' + (rating.goal ?? '未记录'),
    count: rating.ranking.length,
    step(index) {
      const r = rating.ranking[index]
      return {
        basis: '仿真评价',
        stamp: '策略 ' + (index + 1) + ' · ' + r.policy,
        title: r.eligible ? '通过硬约束' : '被硬约束排除',
        detail:
          '基线 ' +
          rating.baseline +
          ' · 推荐 ' +
          (rating.recommended ?? '无') +
          '。记录只适用于本批输入与目标。',
        boards: [
          {
            name: r.policy,
            result:
              '综合分 ' +
              fmt(r.score, 5) +
              '　·　' +
              (rating.pareto.includes(r.policy) ? '位于 Pareto 前沿' : '不在前沿'),
            note: r.reasons.join('、') || '未列出拒绝原因',
            headers: ['评价项', '得分贡献'],
            rows: Object.entries(r.metric_contributions ?? {}).map(([k, n]) => [k, fmt(n, 5)]),
          },
        ],
        rule: '先逐样本执行硬约束，再对可比较的指标加权。同一场景摘要只算一个独立样本。综合分用于比较策略，和节点评分元组用途不同。',
        example: '假如同一份静态快照用不同种子得到了相同摘要，重复运行不能算作多个独立场景。',
        question: '综合分最高就可以直接切换吗？',
        answer:
          '还要核实输入来源、映射、审核资格、项目权限和策略版本。可应用的候选也需要人工确认。',
        limit: '指标缺失不补零。不能把研究排名外推到不同负载或物理设备。',
        terms: ['Pareto', 'Snapshot', 'Shadow'],
        refs: ['rating', 'approval'],
      }
    },
  }
}

function reservations(batch?: Replay) {
  return numeric(batch?.active_reservations) ? fmt(batch.active_reservations) : '未记录'
}

export function controlGuide(actions: Action[], origin: string, start = 0): Guide {
  return {
    name: '审批与回滚',
    origin: 'ORBIT · 已有操作记录',
    evidence:
      origin + '。这里只读 actions。图中的实验与版本号属于记录发生时，操作不会在当前系统重新执行。',
    count: actions.length,
    start,
    step(i): Step {
      const action = actions[i]
      const common = {
        basis: '历史操作记录',
        stamp: action.kind + ' · ' + action.created_at,
        terms: ['Snapshot', 'Shadow', 'Fake'],
        example: '假如另一人先更新了项目版本，旧版本申请应被拒绝，审核人须核对当前版本和原请求号。',
        question: '切换策略会强制迁移已运行的任务吗？',
        answer: '不会。策略变更影响后续符合条件的决策，已有预留、租约和执行仍按原路径处理。',
        limit: '预演、影子和复验都有独立记录。推荐与模拟结果不会自行修改策略。',
      }
      switch (action.kind) {
        case 'replay': {
          const data = action.data
          const previous = actions
            .slice(0, i)
            .find((a) => a.kind === 'replay' && !a.data.clock_retries)
          const valid = !data.clock_retries
          const same =
            previous?.kind === 'replay' &&
            !!data.workload_digest &&
            previous.data.workload_digest === data.workload_digest
          const compare = data.comparison
          return {
            ...common,
            title: valid
              ? (previous ? '隔离复验' : '记录基线') + ' · v' + data.version
              : '时钟回拨，本次排除',
            detail:
              data.evidence_kind +
              ' · ' +
              data.policy +
              ' · 完成 ' +
              data.completed +
              ' / ' +
              data.submitted +
              ' 个任务 · 活动预留 ' +
              reservations(data),
            boards: [
              {
                name:
                  '隔离 Mini · ' +
                  (valid
                    ? previous
                      ? same
                        ? '负载摘要相同'
                        : '负载不一致，禁止对照'
                      : '首次有效记录'
                    : '不用于对照'),
                result: valid ? '仿真落点匹配率 ' + pct(compare?.match_rate) : '不作为审批基线',
                note:
                  valid && same && numeric(compare?.mean_wait_delta)
                    ? '相比基线平均等待变化 ' +
                      fmt(compare.mean_wait_delta, 5) +
                      ' 秒' +
                      (compare.regressed == null
                        ? ''
                        : compare.regressed
                          ? ' · 触发退化提示'
                          : ' · 未触发退化提示')
                    : '没有可比较的基线差值。',
                formula: 'workload_digest · ' + (data.workload_digest || '未记录'),
              },
            ],
            rule: '复验真正走 Mini 控制面，设备和运行耗时由替身模拟。按队序关联该策略首个仿真种子。与首次有效基线比较，平均等待增幅同时超过 15% 和 50 ms 才提示退化。',
            example: '假如只比较表格行号，任务 ID 或顺序在新批次改变后，容易把不同任务当作同一个。',
            question: '有些落点不同，能断定评分代码有错吗？',
            answer:
              '不能。先核对输入、策略、种子和队序。真实事务、轮询和执行时序也会影响可用资源。',
            limit: '匹配率与性能提升是两件事。时钟回拨的批次只留原始记录。',
            refs: ['compare'],
          }
        }
        case 'preview':
          return {
            ...common,
            title: '先看变更范围',
            detail: '当前版本 v' + action.data.version + ' · ' + action.data.scope,
            boards: [{ name: '预演', result: action.data.current + ' → ' + action.data.candidate }],
            rule: '预演说明哪个项目版本将受影响。此时仍未批准，不新增策略版本。',
            refs: ['approval'],
          }
        case 'shadow': {
          const data = action.data
          return {
            ...common,
            title: '比较两份只读落点',
            detail: data.evidence_kind + ' · v' + data.version + ' · 候选 ' + data.candidate,
            boards: [
              {
                name: '同一资源视图',
                result: '记录 ' + data.decisions.length + ' 个任务的影子选择',
                headers: ['任务', '当前 / 候选', '离线及当前侧拒因'],
                rows: data.decisions.map((d) => [
                  d.task_id,
                  (d.current_worker ?? '未放置') + ' → ' + (d.candidate_worker ?? '未放置'),
                  Object.entries(d.rejected)
                    .map(([k, v]) => k + ' ' + refusal(v))
                    .join('、') || '未列出',
                ]),
              },
            ],
            rule: '每项任务都在同一个只读视图上独立试算。前一个任务的结果不会占掉后一个任务看到的资源。',
            question: '影子落点和实际落点一定不同吗？',
            answer: '可能一致。连续决策还会受到先前预留和完成时序的影响，是否不同要看复验。',
            refs: ['approval', 'shadow', 'choose'],
          }
        }
        case 'fault': {
          const data = action.data
          return {
            ...common,
            title: '检查节点故障记录',
            detail: '核对故障与恢复两个阶段的执行结果。',
            boards: [
              {
                name: '隔离节点事件',
                result:
                  data.events
                    ?.map((e) => ('worker' in e ? e.event + ' ' + (e.worker ?? '') : e.event))
                    .join(' → ') || '未记录节点变化',
                rows: [
                  [
                    '故障期间',
                    fmt(data.impaired?.completed),
                    fmt(data.impaired?.submitted),
                    reservations(data.impaired),
                  ],
                  [
                    '恢复后',
                    fmt(data.recovered?.completed),
                    fmt(data.recovered?.submitted),
                    reservations(data.recovered),
                  ],
                ],
                headers: ['批次', '完成', '提交', '活动预留'],
              },
            ],
            rule: '节点下线会改变放置候选。故障和恢复两批单独统计。即使全部完成，也要核对活动预留是否归零，缺记录时不能判定资源已归还。',
            limit: 'ORBIT 节点故障演练与 STORM 的推理副本故障是两份独立记录。',
            refs: ['compare'],
          }
        }
        case 'apply':
        case 'rollback': {
          const back = action.kind === 'rollback'
          return {
            ...common,
            title: back ? '回滚也会新增版本' : '应用记录已写入',
            detail: '已记录的策略变化，只影响后续符合条件的放置。',
            boards: [
              {
                name: back ? '回滚记录' : '批准记录',
                result:
                  action.data.previous_policy +
                  ' → ' +
                  action.data.policy +
                  ' · v' +
                  action.data.version,
              },
            ],
            rule: back
              ? '回滚在当前版本后追加上一策略，保留审计链。即使 Lab 离线，只要 Mini 可访问并通过权限和版本检查，仍可申请回滚。'
              : '应用前要核实在线来源、无扰动、精准映射、硬约束、同版本预演和影子。隔离演示还要有该版本的有效基线。Owner 确认后由 Mini 核对预期版本并写入。',
            refs: [back ? 'rollback' : 'approval'],
          }
        }
      }
    },
  }
}
