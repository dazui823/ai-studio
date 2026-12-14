interface DayPoint {
  date: string
  revenue: number
}

interface Props {
  days: DayPoint[]
}

/** 本月每日营收柱状图，纯 div + 百分比高度，不引图表库 */
export default function DailyRevenueChart({ days }: Props) {
  const max = Math.max(...days.map((d) => d.revenue), 1)
  const first = days[0]?.date.slice(5) ?? ''
  const last = days[days.length - 1]?.date.slice(5) ?? ''

  return (
    <div className="chart-wrap">
      <div className="chart-bars">
        {days.map((d) => {
          const zero = d.revenue <= 0
          const h = zero ? 0 : Math.max(4, (d.revenue / max) * 100)
          return (
            <div
              className="chart-col"
              key={d.date}
              title={`${d.date.slice(5)}　${d.revenue.toFixed(2)} 元`}
            >
              <div
                className={`chart-bar${zero ? ' zero' : ''}`}
                style={{ height: `${h}%` }}
              />
            </div>
          )
        })}
      </div>
      <div className="chart-axis">
        <span>{first}</span>
        <span>{last}</span>
      </div>
    </div>
  )
}