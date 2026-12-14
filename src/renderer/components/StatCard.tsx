import type { ReactNode } from 'react'

export type StatTone = 'primary' | 'success' | 'danger' | 'warn' | 'purple'

interface Props {
  label: string
  value: string
  /** 数字下面那行小字 */
  sub?: string
  /** 环比百分比，正数涨、负数跌；不传就不显示 */
  delta?: number | null
  /** 右下角迷你趋势图的数据，不传就不显示 */
  spark?: number[]
  tone?: StatTone
  icon?: ReactNode
}

/** 迷你面积折线，纯 SVG，宽高固定 */
function Spark({ data }: { data: number[] }) {
  if (data.length < 2) return null
  const w = 66
  const h = 26
  const max = Math.max(...data)
  const min = Math.min(...data)
  const span = max - min || 1
  const pts = data.map((v, i) => {
    const x = (i / (data.length - 1)) * w
    const y = h - ((v - min) / span) * (h - 3) - 1.5
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })
  const area = `0,${h} ${pts.join(' ')} ${w},${h}`

  return (
    <svg className="stat-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <polygon className="spark-area" points={area} />
      <polyline className="spark-line" points={pts.join(' ')} />
    </svg>
  )
}

export default function StatCard({
  label,
  value,
  sub,
  delta,
  spark,
  tone = 'primary',
  icon
}: Props) {
  const hasDelta = typeof delta === 'number' && Number.isFinite(delta)

  return (
    <div className={`stat-card tone-${tone}`}>
      <div className="stat-head">
        {icon && <span className="stat-icon">{icon}</span>}
        <span className="stat-label">{label}</span>
      </div>
      <div className="stat-num">{value}</div>
      <div className="stat-foot">
        <span className="stat-sub">
          {hasDelta && (
            <em className={`stat-delta ${delta >= 0 ? 'up' : 'down'}`}>
              {delta >= 0 ? '↑' : '↓'}
              {Math.abs(delta).toFixed(1)}%
            </em>
          )}
          {sub && <span>{sub}</span>}
        </span>
        {spark && spark.length > 1 && <Spark data={spark} />}
      </div>
    </div>
  )
}