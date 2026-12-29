import type { Trace } from './LiveGateway'
function calcDelta(a: number | null, b: number | null): number | null {
  if (a === null || b === null) {
    return null
  }
  return b - a
}

function formatNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10
  const safe = Object.is(rounded, -0) ? 0 : rounded
  return safe.toLocaleString('en-US', {
    maximumFractionDigits: Number.isInteger(safe) ? 0 : 1,
  })
}

function formatMs(value: number | null): string {
  if (value === null) {
    return '—'
  }
  return `${formatNumber(value)} ms`
}

function formatDelta(delta: number | null): string {
  if (delta === null) {
    return '—'
  }
  const rounded = Math.round(delta * 10) / 10
  if (rounded === 0) {
    return '0 ms'
  }
  if (rounded > 0) {
    return `+${formatNumber(rounded)} ms`
  }
  return `-${formatNumber(Math.abs(rounded))} ms`
}

const phases = ['总耗时', '首包', '首 Token', '释放', '结算']
function times(t: Trace) {
  const at = (stage: string) => t.events.find((e) => e.stage === stage)?.elapsed_ms ?? null
  return [t.duration_ms, t.first_chunk_ms, t.first_token_ms, at('release'), at('usage')]
}
export function TraceCompare({ a, b }: { a: Trace; b: Trace }) {
  const A = times(a),
    B = times(b)
  const max = Math.max(0.001, ...[...A, ...B].map((n) => n ?? 0))
  return (
    <section className="ot-compare">
      <div>
        <b>A / B</b>
        <span>A {a.request_id.slice(0, 8)}</span>
        <span>B {b.request_id.slice(0, 8)}</span>
        <span>B − A</span>
      </div>
      {phases.map((name, i) => (
        <div key={name}>
          <span>{name}</span>
          {[A[i], B[i]].map((n, j) => (
            <span key={j}>
              {formatMs(n)}
              {n !== null && <i style={{ width: String((n / max) * 100) + '%' }} />}
            </span>
          ))}
          <strong>{formatDelta(calcDelta(A[i], B[i]))}</strong>
        </div>
      ))}
      <small>从鉴权通过起算 · 缺失观测不参与差值</small>
    </section>
  )
}
