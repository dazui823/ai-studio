interface Props {
  page: number
  pageSize: number
  /** 总条数 */
  total: number
  onChange: (page: number) => void
}

/** 条数不够一页时整条不渲染：不给小数据量加无意义的分页 */
export default function Pager({ page, pageSize, total, onChange }: Props) {
  if (total <= pageSize) return null

  const pages = Math.max(1, Math.ceil(total / pageSize))
  const from = (page - 1) * pageSize + 1
  const to = Math.min(page * pageSize, total)

  return (
    <div className="pager">
      <span className="pager-info">
        第 {from}–{to} 条，共 {total} 条
      </span>
      <div className="pager-ops">
        <button className="pager-btn" disabled={page <= 1} onClick={() => onChange(page - 1)}>
          上一页
        </button>
        <span className="pager-num">
          {page} / {pages}
        </span>
        <button className="pager-btn" disabled={page >= pages} onClick={() => onChange(page + 1)}>
          下一页
        </button>
      </div>
    </div>
  )
}