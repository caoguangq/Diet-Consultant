const W = 320
const H = 190
const PAD = { l: 38, r: 12, t: 14, b: 26 }

export function WeightChart({
  points,
  targetKg,
}: {
  points: { date: string; kg: number; standard?: boolean }[]
  targetKg?: number
}) {
  if (points.length === 0) return <div className="empty">暂无体重数据</div>
  const vals = points.map((p) => p.kg)
  if (targetKg) vals.push(targetKg)
  let min = Math.min(...vals)
  let max = Math.max(...vals)
  if (max - min < 1) {
    max += 0.5
    min -= 0.5
  }
  min = Math.floor((min - 0.3) * 2) / 2
  max = Math.ceil((max + 0.3) * 2) / 2
  const x = (i: number) =>
    points.length === 1 ? PAD.l + (W - PAD.l - PAD.r) / 2 : PAD.l + (i * (W - PAD.l - PAD.r)) / (points.length - 1)
  const y = (kg: number) => PAD.t + ((max - kg) / (max - min)) * (H - PAD.t - PAD.b)
  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.kg).toFixed(1)}`).join(' ')
  const ticks: number[] = []
  const startTick = Math.round(min * 2)
  const endTick = Math.round(max * 2)
  for (let i = startTick; i <= endTick; i++) ticks.push(i / 2)
  const labelEvery = ticks.length > 8 ? Math.ceil(ticks.length / 8) : 1
  const first = points[0].date.slice(5)
  const last = points[points.length - 1].date.slice(5)

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-label="体重趋势图">
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth="1" />
          {(ticks.length - 1 - i) % labelEvery === 0 && (
            <text x={PAD.l - 5} y={y(t) + 3} textAnchor="end" fontSize="9" fill="var(--muted)">{t.toFixed(1)}</text>
          )}
        </g>
      ))}
      {targetKg != null && (
        <line x1={PAD.l} x2={W - PAD.r} y1={y(targetKg)} y2={y(targetKg)} stroke="var(--warn)" strokeDasharray="4 3" strokeWidth="1" />
      )}
      <path d={path} fill="none" stroke="var(--accent)" strokeWidth="2" />
      {points.map((p, i) => (
        <circle
          key={i}
          cx={x(i)}
          cy={y(p.kg)}
          r="4"
          fill={p.standard === false ? 'var(--card)' : 'var(--accent)'}
          stroke="var(--accent)"
          strokeWidth="1.5"
        >
          <title>{`${p.date} ${p.kg} kg${p.standard === false ? '（非标准）' : ''}`}</title>
        </circle>
      ))}
      <text x={PAD.l} y={H - 8} fontSize="9" fill="var(--muted)">{first}</text>
      {points.length > 1 && <text x={W - PAD.r} y={H - 8} textAnchor="end" fontSize="9" fill="var(--muted)">{last}</text>}
    </svg>
  )
}

export function BarChart({
  data,
  low,
  high,
  unit,
}: {
  data: { date: string; value: number }[]
  low: number
  high: number
  unit: string
}) {
  if (data.length === 0) return <div className="empty">暂无数据</div>
  const H = 170
  const L = 36
  const R = 8
  const T = 12
  const B = 24
  const peak = Math.max(high, ...data.map((d) => d.value), 1) * 1.12
  const slot = (W - L - R) / data.length
  const barW = Math.max(2, Math.min(14, slot * 0.62))
  const y = (v: number) => T + (1 - v / peak) * (H - T - B)

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img" aria-label={`柱状图（${unit}）`}>
      <rect x={L} y={y(high)} width={W - L - R} height={Math.max(1, y(low) - y(high))} fill="var(--green-soft)" />
      <line x1={L} x2={W - R} y1={y(low)} y2={y(low)} stroke="var(--green)" strokeDasharray="3 3" strokeWidth="1" opacity="0.7" />
      <line x1={L} x2={W - R} y1={y(high)} y2={y(high)} stroke="var(--green)" strokeDasharray="3 3" strokeWidth="1" opacity="0.7" />
      {[0, peak].map((t, i) => (
        <text key={i} x={L - 5} y={y(t) + 3} textAnchor="end" fontSize="9" fill="var(--muted)">{Math.round(t)}</text>
      ))}
      {data.map((d, i) => {
        const cx = L + i * slot + slot / 2
        const h = Math.max(0, y(0) - y(d.value))
        return d.value > 0 ? (
          <rect key={i} x={cx - barW / 2} y={y(d.value)} width={barW} height={h} rx={2} fill="var(--accent)">
            <title>{`${d.date} ${Math.round(d.value)} ${unit}`}</title>
          </rect>
        ) : null
      })}
      <text x={L} y={H - 8} fontSize="9" fill="var(--muted)">{data[0].date.slice(5)}</text>
      <text x={W - R} y={H - 8} textAnchor="end" fontSize="9" fill="var(--muted)">{data[data.length - 1].date.slice(5)}</text>
    </svg>
  )
}
