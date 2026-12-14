interface Row {
  name: string
  amount: number
}

interface Props {
  rows: Row[]
}

/** 本月进货排行，横向条 */
export default function SupplierRank({ rows }: Props) {
  if (rows.length === 0) {
    return <div className="empty">本月还没进货记录</div>
  }
  const max = rows[0]?.amount || 1

  return (
    <div className="rank-list">
      {rows.map((r, i) => (
        <div className="rank-row" key={r.name}>
          <span className="rank-no">{i + 1}</span>
          <span className="rank-name" title={r.name}>
            {r.name}
          </span>
          <span className="rank-track">
            <span
              className="rank-fill"
              style={{ width: `${Math.max(2, (r.amount / max) * 100)}%` }}
            />
          </span>
          <b className="rank-amt">
            {r.amount.toLocaleString('zh-CN', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2
            })}
          </b>
        </div>
      ))}
    </div>
  )
}