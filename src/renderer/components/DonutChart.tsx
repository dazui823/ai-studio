interface Slice {
  label: string
  value: number
}

interface Props {
  slices: Slice[]
  centerLabel: string
  centerValue: string
}

const COLORS = ['var(--primary)', 'var(--success)', 'var(--warn)', 'var(--danger)']

const R = 46
const CIRC = 2 * Math.PI * R

/** 环形构成图：纯 SVG 描边弧，中心显示合计 */
export default function DonutChart({ slices, centerLabel, centerValue }: Props) {
  const total = slices.reduce((s, x) => s + x.value, 0)
  let acc = 0

  return (
    <div className="donut-wrap">
      <div className="donut-dial">
        <svg viewBox="0 0 120 120" className="donut-svg">
          <circle cx="60" cy="60" r={R} fill="none" stroke="var(--border-soft)" strokeWidth="14" />
          {slices.map((s, i) => {
            const len = total > 0 ? (s.value / total) * CIRC : 0
            const node = (
              <circle
                key={s.label}
                cx="60"
                cy="60"
                r={R}
                fill="none"
                stroke={COLORS[i % COLORS.length]}
                strokeWidth="14"
                strokeDasharray={`${len.toFixed(2)} ${(CIRC - len).toFixed(2)}`}
                strokeDashoffset={(-acc).toFixed(2)}
                transform="rotate(-90 60 60)"
              />
            )
            acc += len
            return node
          })}
        </svg>
        <div className="donut-center">
          <span>{centerLabel}</span>
          <strong>{centerValue}</strong>
        </div>
      </div>

      <ul className="donut-legend">
        {slices.map((s, i) => (
          <li key={s.label}>
            <i style={{ background: COLORS[i % COLORS.length] }} />
            <span className="donut-name">{s.label}</span>
            <em className="donut-pct">{total > 0 ? ((s.value / total) * 100).toFixed(1) : '0.0'}%</em>
            <b className="donut-amt">{s.value.toFixed(2)}</b>
          </li>
        ))}
      </ul>
    </div>
  )
}