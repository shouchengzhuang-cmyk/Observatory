import { divergence, frames, labels, nodeName, reason, explain, jobSpan } from '../model.ts'
import type { Policy, Run, Tick } from '../types.ts'
import { keyText, miniKey, miniRule, refusal, type Board, type Guide } from './guide.ts'
import { mini } from './records.ts'

const titles = { arrive: '到达', wait: '等待', place: '放置', finish: '完成', preempt: '被抢占' }
const keys = { binpack: '(−D, −C, −M, id)', spread: '(D, 0, R, id)', fit: '(L, −D, −C, −M, id)' }

// A cursor picks a prefix on each side. Equal timestamps can contain many actions.
// Pair the next records only at equal times. Never sort or deduplicate the streams.
export function moments(left: Tick[], right: Tick[]) {
  const steps = []
  let a = 0,
    b = 0
  while (a < left.length || b < right.length) {
    const time = Math.min(left[a]?.time ?? Infinity, right[b]?.time ?? Infinity)
    const first = left[a]?.time === time ? left[a++] : undefined
    const second = right[b]?.time === time ? right[b++] : undefined
    steps.push({ time, first, second, a, b })
  }
  return steps
}

function labBoard(run: Run, policy: Policy, count: number, e?: Tick): Board {
  const r = run.results[policy]
  const frame = frames(run.input, { ...r, events: r.events.slice(0, count) }).at(-1)
  const nodes = frame?.nodes.map((row, i) => ({
    name: nodeName(i),
    slots: row.map((id) => (id === null ? null : 'J' + id)),
  }))
  const queue = frame?.queue.map((j) => 'J' + j.id).join(' · ') || '空'
  const side: Board = {
    name: labels[policy],
    result: '本步无新事件',
    nodes,
    note: '排队 · ' + queue,
  }
  if (count === r.events.length) {
    const tail = run.input.jobs.at(-1)!
    const start = jobSpan(r, tail.id).place?.time
    side.note =
      '平均等 ' +
      Number(r.summary.average_queue_latency_seconds.toFixed(3)) +
      ' 秒　·　旧碎片指标 ' +
      r.summary.fragmented_gpu_seconds +
      ' 卡秒（含总量不足时段）'
    if (start !== undefined)
      side.note += '　·　J' + tail.id + ' 共等 ' + (start - tail.arrival_time) + ' 秒'
  }
  if (!e) return side
  const job = run.input.jobs.find((j) => j.id === e.job)!
  const id = 'J' + job.id
  const status = {
    arrive: '进入队列，需要 ' + job.gpu_count + ' 卡',
    wait: '等待 · ' + (explain(e, job) || '原因未记录'),
    place: '放在 ' + nodeName(e.node!) + '，占 ' + job.gpu_count + ' 卡',
    finish: '完成，释放 ' + job.gpu_count + ' 卡',
    preempt: '让出资源，重新排队',
  }
  side.result = id + ' ' + status[e.kind]
  if (e.kind === 'place' || e.kind === 'wait') {
    side.headers = ['候选', '放置前', '首个拒因 / 评分元组']
    side.rows = e.candidates.map((c) => [
      nodeName(c.node),
      '余 ' + c.free + ' 卡',
      c.reason ? (reason[c.reason] ?? c.reason) + ' · ' + c.reason : keyText(c.score),
    ])
    side.focus = e.node === null ? undefined : nodeName(e.node)
    side.formula = e.candidates.length
      ? '升序 ' + keys[policy] + (policy === 'spread' ? ' · 0 固定占位' : ' · 负号让高占比靠前')
      : '缺少候选，无法还原排序'
  }
  if (e.kind === 'place') side.note += '　·　' + id + ' 已等 ' + (e.time - job.arrival_time) + ' 秒'
  return side
}

export function labGuide(
  run: Run,
  pair: Policy[],
  name: string,
  time?: number,
  selected?: number,
): Guide {
  const [a, b] = pair
  const left = run.results[a],
    right = run.results[b]
  const steps = moments(left.events, right.events)
  const diff = divergence(left, right)
  const jump = diff && steps.findIndex((s) => s.first === diff || s.second === diff)
  const start =
    time == null
      ? 0
      : steps.findLastIndex(
          (s) =>
            s.time <= time &&
            (selected == null || s.first?.job === selected || s.second?.job === selected),
        )
  const jobs = run.input.jobs,
    c = run.input.cluster
  const summary =
    c.worker_count +
    ' 台 × ' +
    c.gpus_per_worker +
    ' 卡。任务依次要 ' +
    jobs
      .slice(0, 6)
      .map((j) => j.gpu_count)
      .join('、') +
    (jobs.length > 6 ? '…' : '') +
    ' 卡。每个任务要放在同一台上。'
  return {
    name,
    origin: 'Observatory 内置仿真 · ' + run.schema_version,
    evidence:
      run.engine +
      ' · input_digest ' +
      run.input_digest +
      '。按每侧原始数组顺序播放，同秒各取下一条。每个方格只代表一张模拟卡的数量。',
    count: steps.length,
    start: Math.max(0, start),
    jump: jump != null && jump >= 0 ? jump : undefined,
    step(index) {
      const { time, first, second, a: n, b: m } = steps[index]
      const e = (first ?? second)!
      const j = jobs.find((x) => x.id === e.job)!
      const decision = [first, second].some(
        (event) => event?.kind === 'place' || event?.kind === 'wait',
      )
      const waiting = first?.kind === 'wait' || second?.kind === 'wait'
      const done = index === steps.length - 1
      const title =
        first && second && first.job !== second.job
          ? 'J' +
            first.job +
            ' ' +
            titles[first.kind] +
            '　/　J' +
            second.job +
            ' ' +
            titles[second.kind]
          : 'J' +
            e.job +
            ' ' +
            (first && second && first.kind !== second.kind ? '能放下吗？' : titles[e.kind])
      const detail =
        first && second && first.job !== second.job
          ? '同一秒内两侧在处理不同任务。分别看事件、队列与卡槽变化。'
          : 'J' +
            j.id +
            ' 需要 ' +
            j.gpu_count +
            ' 卡、' +
            j.cpu_millicores +
            'm CPU（1000m = 1 核）、' +
            j.memory_mb +
            ' MB，运行 ' +
            j.duration_seconds +
            ' 秒。'
      const fit = pair.includes('fit')
      return {
        basis: '仿真记录',
        stamp: '仿真 ' + time + ' s · ' + [first?.kind, second?.kind].filter(Boolean).join(' / '),
        title: index === jump ? '首次分歧 · J' + e.job : title,
        detail:
          index === 0
            ? summary
            : done
              ? '两条轨迹均已结束。对照最后一项任务的等待时间与全体平均值。'
              : detail,
        boards: [labBoard(run, a, n, first), labBoard(run, b, m, second)],
        rule: done
          ? '等待从到达到首次放置。旧碎片卡秒按时间累计各机小于队首需求的空闲卡，包含全局卡数也不足的时段。'
          : decision
            ? (waiting ? '卡数足够还得集中在一台，CPU、内存和并发也要通过。' : '') +
              '先看首个拒因。合格节点的键从左到右比，第一处较小者优先。C、M、G 是放置后的 CPU、内存、GPU 占比，D 取三者最大值，R 是已有任务数，id 从 0 开始。' +
              (fit ? 'L 是按事先声明的需求权重计算的可放份数损失。' : '')
            : e.kind === 'arrive'
              ? '到达只进队列，不占卡。同一时刻先释放，再接纳到达，按优先级从高到低、到达从早到晚、编号从小到大尝试各卡数组的队首。'
              : '完成后归还资源。同一秒里后续到达和重新尝试仍需逐条看。右侧或左侧如果没有新事件，就保留上一步的资源状态。',
        example:
          '假如把两台机器的空卡数直接相加，3+3 会被误判为能放一个同机 4 卡任务。但换成两个同机 3 卡任务，3+3 反而可以并行。',
        question: decision
          ? '合格节点空卡一样多，为什么仍可能选择不同？'
          : '为什么同一秒要按好几次下一步？',
        answer: decision
          ? 'CPU 或内存也可能成为占比最高的资源。还要比较完整排序键和节点编号。'
          : '一秒内可能发生多次到达、放置或完成。原工作台的时刻游标合并显示最后一帧，这里保留每侧事件顺序。',
        limit:
          '内置实验使用同构模拟器和自身排序键。Mini 还要检查设备、标签、配额、并发冲突和真实预留。下一课可选「Mini 选机」。',
        terms: [
          'GPU',
          'CPU',
          'Worker',
          'Queue',
          labels[a],
          labels[b],
          'Tuple',
          'Dominant',
          'Fragmentation',
        ],
        refs: ['simulate', 'fit', 'frame'],
      }
    },
  }
}

export function miniGuide(): Guide {
  return {
    name: 'Mini 选机',
    origin: 'Mini · 纯函数实算',
    evidence:
      'Mini 0.9.0 · choose_placement · record_lessons.py。A/B/C 在线，Docker 并发上限 4，各 8000m CPU、8192 MB 内存。每台 4 张健康 LUCID-16，显存总量与空闲量均设 16384 MB。B、C 各一个背景任务，占 1000m、1024 MB 和 2 / 4 卡。无标签与型号限制，显存请求为 0。',
    count: 6,
    jump: 1,
    step(i) {
      const round = Math.floor(i / 3),
        phase = i % 3
      const [left, right] = [mini[round], mini[round + 2]]
      const boards = [left, right].map((record): Board => {
        const { chosen, count, before } = record
        const target = before.find((n) => n.id === chosen)
        const slots = before.map((n) => ({
          name: n.id,
          slots: Array.from({ length: 4 }, (_, k) =>
            k < 4 - n.free
              ? '占'
              : phase === 2 && n.id === chosen && k < 4 - n.free + count
                ? record.job
                : null,
          ),
        }))
        const possible = before.filter((n) => n.score)
        const result =
          phase === 0
            ? possible.length
              ? possible.map((n) => n.id).join('、') + ' 通过过滤'
              : '没有节点满足条件'
            : chosen
              ? phase === 1
                ? '首选 ' + chosen
                : '假设已在 ' + chosen + ' 预留 ' + count + ' 卡'
              : '没有可行落点'
        return {
          name: labels[record.policy as Policy],
          result,
          nodes: slots,
          note:
            phase === 2
              ? '假设预留后余卡 · ' +
                slots.map((n) => n.slots.filter((s) => s === null).length).join(' + ')
              : phase === 1 && target
                ? '选卡 · ' + target.devices.join('、')
                : '放置前余卡 · ' + before.map((n) => n.free).join(' + '),
          focus: phase === 1 ? (chosen ?? undefined) : undefined,
          headers:
            phase === 0
              ? ['节点', '已占 CPU / 内存 / 并发任务数', '筛选结果']
              : ['节点', '放置前', '评分 / 首个拒因'],
          rows:
            phase === 2
              ? undefined
              : before.map((n) => [
                  n.id,
                  phase === 0
                    ? n.cpu + 'm / ' + n.memory + ' MB / ' + n.running
                    : '余 ' + n.free + ' 卡',
                  n.reason ? refusal(n.reason) : phase === 0 ? '合格' : keyText(n.score),
                ]),
          formula:
            phase === 1
              ? '升序 ' +
                miniKey(record.policy) +
                (record.policy === 'binpack' ? ' · 负号让高占比靠前' : ' · 先比 D，再比 P、R')
              : undefined,
        }
      })
      return {
        basis:
          phase === 2 ? '假设预留 · 未提交' : round ? '假设续算 · 规则试算' : '规则试算 · 未提交',
        stamp: '合成输入 · ' + left.job + ' · ' + ['过滤', '排名', '假设预留'][phase],
        title: [
          '两张卡，哪些节点能接？',
          '为什么首选不同？',
          '先把 J1 的选择记下来',
          '四张卡，哪台还能接？',
          '只给合格节点打分',
          '手算落点与真实提交',
        ][i],
        detail:
          left.job +
          ' 要 ' +
          left.count +
          ' 卡、1000m CPU（1 核）、1024 MB，优先级 ' +
          left.priority +
          '。' +
          (round ? '假设 J1 尚未释放。' : '先处理 J1，再处理 J2。'),
        boards,
        rule:
          phase === 0
            ? '先查在线、超配、并发、运行时、CPU、内存、标签、污点，再按健康、已分配、型号、显存和卡数筛设备。保留首个拒因。通过筛选的卡按可用显存、显存总量、UUID 升序取足。'
            : phase === 1
              ? (round
                  ? 'Spread 一侧总余卡为 4，最大单机余 2，无法评分。'
                  : 'J1 放到 A，D = max(1/8, 1/8, 2/4) = 0.5。放到 B，D = max(2/8, 2/8, 4/4) = 1。') +
                miniRule
              : '纯函数只返回候选。图中按选中设备构造下一份输入。真正的 Mini 还需提交预留事务，Worker 领取后才执行。',
        example:
          '假设另一位调度者抢先占了 A 的一张卡，就要重新检查可用资源，不能沿用旧结果直接开工。',
        question: phase === 1 ? '为什么 Binpack 的负号不会选反？' : '如果把两台余卡拼在一起呢？',
        answer:
          phase === 1
            ? '同一惩罚下比较 −D，−1 小于 −0.5，升序会先取主导占比更高的节点。'
            : '这个批任务只能落在一个 Worker 上。Lab 部分原生场景可以研究跨机分配，两种前提不能互换。',
        limit:
          '本例调用真实选机函数并手工更新合成快照，不运行数据库事务。J1 计划 3 秒、J2 计划 2 秒，时长没有进入评分，也无法据此得到实际等待。',
        terms: ['Worker', 'CPU', 'Binpack', 'Spread', 'Tuple', 'Dominant', 'Reservation'],
        refs: ['filter', 'choose', 'rank'],
      }
    },
  }
}
