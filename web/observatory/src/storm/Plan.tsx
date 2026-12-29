import {
  ArrowRight,
  BookOpen,
  Cable,
  CircleCheck,
  GitFork,
  Layers,
  Network,
  Radio,
  Server,
  Waypoints,
} from 'lucide-react'
import { faultNames, fmt, seconds, type Config, type Catalog } from './model'

export function PlanStats({ config: c }: { config: Config }) {
  const cards = [
    ['计划副本', fmt(c.nodes * c.replicas)],
    ['逻辑槽位', fmt(c.nodes * c.replicas * c.slots)],
    ['请求上限', fmt(c.count)],
    ['并发上限', fmt(c.concurrency)],
    ['目标 SLA · ms', fmt(c.sla_ms)],
    ['计划故障', String(c.faults.length)],
  ]
  return (
    <div className="st-metrics">
      {cards.map(([name, value]) => (
        <div key={name}>
          <small>{name}</small>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  )
}
export function Plan({ config: c }: { config: Config }) {
  const atlas = c.pattern === 'atlas'
  const ab = c.preset === '07'
  return (
    <section className="st-curves st-plan">
      <div className="st-line">
        <h2>
          <Waypoints />
          执行计划
        </h2>
        <small>按配置生成 · 未执行</small>
      </div>
      <div className="st-pipeline">
        <div>
          <Radio />
          <strong>{atlas ? 'PAI 衍生' : '合成流量'}</strong>
          <span>
            {fmt(c.tenants)} 租户 · {c.stream ? 'SSE' : '非流式'}
          </span>
        </div>
        <ArrowRight />
        <div>
          <GitFork />
          <strong>
            {ab ? 'Pack → Spread' : c.policy === 'pack' ? 'Pack 集中' : 'Spread 均衡'}
          </strong>
          <span>{ab ? '顺序对照' : '候选评估与选址'}</span>
        </div>
        <ArrowRight />
        <div>
          <Server />
          <strong>{fmt(c.nodes)} 节点</strong>
          <span>每副本 {fmt(c.slots)} 槽</span>
        </div>
      </div>
      {c.faults.length ? (
        <div className="st-planfaults">
          {[...c.faults]
            .sort((a, b) => a.at_ms - b.at_ms)
            .map((f, i) => (
              <span key={i}>
                <Cable />
                {seconds(f.at_ms)} · {f.replica_id} {faultNames[f.kind]} · 持续{' '}
                {seconds(f.duration_ms)}
              </span>
            ))}
        </div>
      ) : (
        <p>
          <CircleCheck />
          未安排故障。启动后可从拓扑选择副本，手动注入故障。
        </p>
      )}
      <p>
        <Network />
        运行时展示槽位、队列、吞吐和延迟。归档后可逐帧查看并导出证据。
      </p>
    </section>
  )
}
export function Library({
  catalog,
  config,
  select,
  locked,
}: {
  catalog: Catalog
  config: Config
  select: (c: Config) => void
  locked: boolean
}) {
  return (
    <section className="st-events st-library">
      <div className="st-line">
        <h2>
          <BookOpen />
          预设库
        </h2>
        <small>{catalog.presets.length} 个实验</small>
      </div>
      <div>
        {catalog.presets.map((p) => (
          <button
            key={p.id}
            disabled={locked}
            title={p.description}
            aria-pressed={p.id === config.preset}
            onClick={() => select(p.config)}
          >
            <b>{p.id}</b>
            <span>
              {p.name}
              <small>{p.description}</small>
            </span>
            {p.config.faults.length > 0 ? <Cable /> : <Layers />}
          </button>
        ))}
      </div>
    </section>
  )
}
