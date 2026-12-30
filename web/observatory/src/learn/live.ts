import type { Records, Timeline } from '../LiveTasks.tsx'
import type { Data as Recovery } from '../LiveRecovery.tsx'
import { displayKind, states, type Entry } from '../storm/model.ts'
import { keyText, miniKey, miniRule, refusal, type Guide, type Step } from './guide.ts'

export function decisionGuide(item: Records['items'][number], partial: boolean): Guide {
  const s = item.snapshot
  const q = s?.request
  const rows =
    s?.candidates.slice().sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity)) ?? []
  const ranked = rows.filter((c) => c.rank != null)
  const placed = item.outcome === 'placed'
  const policy = item.policy.toLowerCase()
  const known = s?.policy_version === 'mini.choose_placement/v1' && miniKey(policy)
  return {
    name: '历史调度证据',
    origin: 'Mini · 已返回的尝试记录',
    count: 1,
    evidence:
      '调度尝试 ' +
      item.id +
      ' · ' +
      item.created_at +
      ' · ' +
      (s?.policy_version ?? '快照未提供') +
      (partial ? '。接口只返回部分尝试。' : ''),
    step() {
      return {
        basis: '历史采集',
        stamp: item.policy + ' · ' + item.outcome,
        title: placed
          ? '已放置至 ' + (item.worker_id ?? '未记录的节点')
          : '尝试结果 · ' + item.outcome,
        detail:
          (q
            ? '需求 ' +
              q.gpu_count +
              ' 卡、' +
              q.cpu_millicores +
              'm CPU、' +
              q.memory_mb +
              ' MiB。每卡显存 ' +
              (q.gpu_memory_mb ?? '未记录') +
              ' MiB，型号 ' +
              (q.gpu_model === null ? '不限' : (q.gpu_model ?? '未记录')) +
              '。'
            : '未取得当时的资源请求。') +
          (item.reason ? '记录原因 · ' + refusal(item.reason) : '未给出额外原因。'),
        boards: [
          {
            name: '候选快照',
            result: !s
              ? '缺少快照，无法还原排名与容量。'
              : (s.truncated ? '候选已截断 · ' : '') +
                '显示 ' +
                rows.length +
                ' / ' +
                s.worker_count +
                ' 个节点，已记录排名 ' +
                ranked.length +
                ' 个',
            headers: ['节点', '可用卡 / CPU / 内存', '运行 / 并发', '排名', '首个拒因 / 原始评分'],
            rows: rows.map((c) => [
              c.worker_id,
              c.gpu_available +
                ' / ' +
                c.cpu_available_millicores +
                'm / ' +
                c.memory_available_mb +
                ' MiB',
              c.running_tasks + ' / ' + c.concurrency,
              c.rank?.toString() ?? '—',
              c.reason ? refusal(c.reason) : keyText(c.score),
            ]),
            focus: placed ? (item.worker_id ?? undefined) : undefined,
            formula: known ? '升序 ' + known : undefined,
            note: '只读放置前快照。实际预留和释放请回到详情核对独立记录。',
          },
        ],
        rule: known
          ? miniRule
          : '数据库里的尝试结果独立于候选缓存。缺少可识别的策略版本时，只读已有字段。',
        example: '假设两个调度者抢同一份资源，排名第一仍可能因预留冲突而没有放置。',
        question: '选机函数返回排名第一就已经占卡了吗？',
        answer: '还没有。要在事务内重新检查资源、配额等条件，并以实际提交结果为准。',
        limit:
          '快照缺失可能来自未采集、过期或读取失败。不能用当前库存倒推过去的排名。可用卡数尚未按该任务的型号、显存筛选。',
        terms: ['Worker', 'CPU', 'MiB', 'Reservation', 'Tuple', 'Dominant'],
        refs: ['evidence', 'filter', 'choose'],
      }
    },
  }
}

export function taskGuide(events: Timeline['events'], start: number, runtime: string): Guide {
  return {
    name: '任务生命周期',
    origin: 'Mini · ' + runtime,
    count: events.length,
    start,
    evidence:
      '任务时间线 · 按 sequence 去重并升序排列。这是进入教学时的记录，关闭后可查看后续进展。',
    step(i) {
      const e = events[i]
      return {
        basis: '历史采集',
        stamp: '#' + e.sequence + ' · ' + e.created_at,
        title: e.event_type,
        detail: '执行编号 ' + (e.execution_id ?? '未记录') + '。本条记录没有设备增减明细。',
        boards: [
          {
            name: '已记录的任务状态',
            result: (e.from_status ?? '前态未记录') + ' → ' + e.status,
            note: '分配后是否已运行、资源何时归还，请按执行编号核对恢复链。',
          },
        ],
        rule: '入队后调度器按资源条件尝试放置。任务被分配以后还要由 Worker 领取并启动。同一任务可以经历不同的执行尝试。',
        example:
          '假如只看最后一次成功，容易漏掉先前那次丢失的执行。保留事件顺序才能解释为什么重派。',
        question: '任务 ID 一样，能断定是同一次执行吗？',
        answer: '还要核对 execution_id。重派后任务 ID 可以不变，执行 ID 已换。',
        limit: '相邻状态只说明记录中的先后，未记录的分支与具体原因需从尝试、日志或恢复链核实。',
        terms: ['Queue', 'Worker', 'Lease', 'Fencing'],
        refs: ['timeline', 'recovery'],
      }
    },
  }
}

export function recoveryGuide(data: Recovery, start: number): Guide {
  return {
    name: '执行与恢复',
    origin: 'Mini · 恢复链',
    count: data.attempts.length,
    start,
    evidence:
      '采样时间 ' +
      data.observed_at +
      (data.truncated ? ' · 记录已截断' : '') +
      '。' +
      data.gaps.join(' '),
    step(i) {
      const a = data.attempts[i]
      const check = data.demo_check?.execution_id === a.execution_id ? data.demo_check : undefined
      return {
        basis: '历史采集',
        stamp: '第 ' + a.attempt + ' 次 · ' + a.status,
        title: '核对执行资格 · ' + a.fence,
        detail:
          '执行 ' +
          a.execution_id +
          ' · 节点 ' +
          (a.worker_id ?? '未记录') +
          ' · 错误码 ' +
          (a.error_code ?? '未记录'),
        boards: [
          {
            name: '资源与资格',
            result:
              '预留 ' +
              (a.gpu_count ?? '未知') +
              ' 卡 · ' +
              (a.released_at ? '释放记录已出现' : '尚无释放记录'),
            headers: ['动作', '时间或结果'],
            rows: [
              ['预留', a.reserved_at ?? '未记录'],
              ['分配', a.assigned_at],
              ['启动', a.started_at ?? '未记录'],
              ['释放', a.released_at ?? '未记录'],
              ['释放原因', a.release_reason ?? '未记录'],
            ],
            note: check
              ? '隔离探测 · 续租 ' +
                (check.renewal_accepted ? '接受' : '拒绝') +
                ' / 写回 ' +
                (check.completion_accepted ? '接受' : '拒绝') +
                '。探测事务回滚。'
              : '无本次执行的旧写者探测证据。',
          },
        ],
        rule: '租约给出期限。回收器处理失联或过期执行，提交后原执行可能失去资格。写回时仍要核对执行 ID、Worker 及会话。',
        example:
          '假如只看时间戳就宣称旧写回被拒，可能忽略回收事务尚未执行。应查执行权隔离（fence）状态和探测结果。',
        question: '恢复次数是否等于应用失败重试次数？',
        answer:
          '二者单列。当前恢复链记录恢复 ' +
          data.recovery_count +
          ' 次，重试 ' +
          data.retry_count +
          ' 次。Outbox 投递也有独立重试。',
        limit:
          '控制面可以挡住过期写回，但无法据此断言外部操作只发生过一次。释放时间也不能反推实际租约截止时间。',
        terms: ['Lease', 'Fencing', 'Reservation', 'Outbox'],
        refs: ['recovery', 'reaper', 'fence', 'outbox'],
      }
    },
  }
}

export type GatewayRow = { stage: string; label: string; elapsed_ms: number }
export function gatewayGuide(rows: GatewayRow[], start: number): Guide {
  return {
    name: '请求时序',
    origin: 'Mini · Gateway',
    count: rows.length,
    start,
    evidence: '按请求内 elapsed_ms 排列。同一毫秒保留原始先后。只读阶段名与时间，不读取请求正文。',
    step(i) {
      const e = rows[i]
      const elapsed = i === 0 ? e.elapsed_ms : e.elapsed_ms - rows[i - 1].elapsed_ms
      return {
        basis: '历史采集',
        stamp: e.stage + ' · ' + e.elapsed_ms + ' ms',
        title: e.label,
        detail:
          '本步与' +
          (i === 0 ? '请求起点' : '上一步') +
          '间隔 ' +
          Number(elapsed.toFixed(3)) +
          ' ms。',
        boards: [
          {
            name: '已观测的阶段',
            result: rows
              .slice(Math.max(0, i - 2), i + 1)
              .map((r) => r.label)
              .join(' → '),
            note: '实际是否取得或释放副本，以本次请求的相关事件与结果字段为准。',
          },
        ],
        rule: 'Gateway 路由一次推理请求。first_chunk 标记收到流式首包，first_token 追踪首个非空文本增量。两项可能不同时出现。',
        example: '假如首个 SSE 块只有角色信息，开始接收并不代表已经看到正文。',
        question: '能把相邻阶段的间隔全算到模型上吗？',
        answer: '不能。间隔包含两个观测点之间的活动，缺少更细记录时无法分解耗时。',
        limit:
          '这里没有重发请求，也没有把未采集的时间补成零。展示的阶段无法证明物理 GPU 参与了推理。',
        terms: ['Gateway', 'Replica', 'SSE'],
        refs: ['proxy', 'sse'],
      }
    },
  }
}

const asText = (v: unknown) =>
  typeof v === 'string' || typeof v === 'number' ? String(v) : '未记录'
function audit(label: string, data: unknown) {
  if (!data || typeof data !== 'object') return []
  const value = data as Record<string, unknown>
  return [
    [
      label,
      asText(value.online_workers),
      asText(value.active_leases),
      asText(value.active_requests),
      asText(value.usage_rows),
    ],
  ]
}
function stormStep(e: Entry): Step {
  const kind = displayKind(e)
  const d = e.detail
  const candidates = Array.isArray(d.candidates)
    ? d.candidates.filter((c) => c && typeof c.replica_id === 'string')
    : []
  const state = Object.hasOwn(states, kind) ? states[kind] : kind
  const event: Record<string, string> = {
    baseline: '故障前的副本状态',
    fault: '已注入故障 · ' + asText(d.kind),
    route: '选路至 ' + asText(d.replica_id),
    heal: '已撤销，仍待健康核验',
    recovery: d.verified === true ? '已核验恢复' : '未记录健康核验结果',
    consistency: d.cleared === true ? '终态清理已核验' : '清理尚未证实',
    request: '请求状态 · ' + asText(d.status),
  }
  const routing = kind === 'route' || kind === 'retry'
  const checks = [
    ...audit('事件时', d.audit),
    ...audit('清理前', d.final),
    ...audit('清理后', d.released),
  ]
  const key =
    d.policy === 'spread'
      ? '升序 (阶段, 0, 节点利用率, 副本利用率, 排队数, 完成数, 副本 ID)'
      : d.policy === 'pack'
        ? '空槽升序 (0, 活跃顺位, 余槽, −副本利用率, −节点利用率, 完成数, 副本 ID)。排队升序 (1, 0, 队列占比, 排队数, 节点利用率, 完成数, 副本 ID)'
        : undefined
  return {
    basis: '历史采集 · 推理演练',
    stamp: '#' + e.seq + ' · ' + e.at_ms + ' ms · ' + e.kind,
    title: Object.hasOwn(event, kind) ? event[kind] : state,
    detail:
      [
        ['故障', d.fault_id],
        ['请求', d.request_id],
        ['节点', d.worker_id],
        ['副本', d.replica_id],
        ['策略', d.policy],
      ]
        .filter(([, v]) => typeof v === 'string')
        .map(([k, v]) => k + ' ' + v)
        .join(' · ') || '此事件没有可用的请求或副本标识。',
    boards: [
      {
        name: '推理演练 · ' + state,
        result:
          typeof d.reason === 'string'
            ? d.reason
            : kind === 'fault'
              ? '设置时长 ' + asText(d.duration_ms) + ' ms'
              : kind === 'recovery' && d.verified === true
                ? '恢复耗时 ' + asText(d.recovery_ms) + ' ms'
                : kind === 'consistency'
                  ? 'cleared = ' + (typeof d.cleared === 'boolean' ? String(d.cleared) : '未记录')
                  : '额外原因未记录',
        formula: routing ? key : undefined,
        headers: checks.length
          ? ['采样', '在线节点', '活动租约', '活动请求', '计费行']
          : ['副本', '候选资格', '分值摘要', '原始理由'],
        rows: checks.length
          ? checks
          : candidates.map((c) => [
              c.replica_id,
              c.eligible === true ? '合格' : c.eligible === false ? '排除' : '未记录',
              asText(c.score),
              asText(c.reason),
            ]),
        focus: asText(d.replica_id),
        note: '单条事件不能说明副本槽位实际增减。请结合前后采样。',
      },
    ],
    rule: routing
      ? '优先选有空槽的副本，其次考虑有排队余量的副本。Spread 比较节点、再比较副本利用率。Pack 的空槽阶段优先压紧活跃副本。界面分值是摘要，完整顺序由 sort_key 决定。'
      : '故障前基线、注入、撤销、健康确认和最终清理有不同含义。按 fault_id 串联，核对 verified 和 cleared 各自的证据。',
    example: '假如刚撤销故障就宣告恢复，可能漏掉仍未通过健康检查的副本。',
    question: routing ? '选中了副本，就能确认请求成功吗？' : '这些请求占用了多少张物理卡？',
    answer: routing
      ? '还要查看同一 request_id 的转发和最终请求结果。'
      : '本地推理演练记录的是模拟副本和逻辑槽位，不能得出物理卡占用。',
    limit:
      'STORM 路由处理推理请求。与 Mini 批任务、ORBIT 节点故障演练分别核对。回看记录不会重新注入故障。',
    terms: ['Replica', 'Gateway', 'Lease'],
    refs: routing ? ['router', 'fault'] : ['fault', 'router'],
  }
}

export function stormGuide(entries: Entry[], origin: string, start = 0): Guide {
  return {
    name: 'STORM 故障',
    origin: 'STORM · 本地推理演练',
    evidence: origin,
    count: entries.length,
    start,
    step: (index) => stormStep(entries[index]),
  }
}
