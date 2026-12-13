import { useEffect, useMemo, useState } from 'react'
import type { QuoteItem } from '../../main/services/ledger.service'

export default function QuotePanel() {
  const [quotes, setQuotes] = useState<QuoteItem[]>([])
  const [kw, setKw] = useState('')
  const [cat, setCat] = useState('全部')

  useEffect(() => {
    void window.ledgerApi.get().then((d) => setQuotes(d.quotes))
  }, [])

  const cats = useMemo(() => {
    const m = new Map<string, number>()
    for (const q of quotes) m.set(q.category, (m.get(q.category) ?? 0) + 1)
    return Array.from(m.entries()).sort((a, b) => b[1] - a[1])
  }, [quotes])

  const list = useMemo(() => {
    const k = kw.trim()
    return quotes
      .filter((q) => cat === '全部' || q.category === cat)
      .filter((q) => !k || q.product.includes(k) || q.spec.includes(k))
      .slice()
      .sort((a, b) => a.product.localeCompare(b.product, 'zh'))
  }, [quotes, kw, cat])

  const priced = quotes.filter((q) => q.price !== null).length

  return (
    <div className="qt-page">
      <div className="ent-head">
        <div>
          <h2>食材报价表</h2>
          <p className="ent-sub">
            从「供货商采购报价单-2026年度」导入，同一品名的不同规格各占一行。
          </p>
        </div>
        <div className="ent-actions">
          <input
            className="qt-search"
            placeholder="搜品名或规格，如 排骨"
            value={kw}
            onChange={(e) => setKw(e.target.value)}
          />
        </div>
      </div>

      <div className="pur-stats">
        <div className="pur-stat">
          <span>报价条目</span>
          <strong>{quotes.length}</strong>
          <em>条</em>
        </div>
        <div className="pur-stat">
          <span>已定价</span>
          <strong>{priced}</strong>
          <em>条</em>
        </div>
        <div className="pur-stat">
          <span>待定/缺价</span>
          <strong className={quotes.length - priced > 0 ? 'pur-owe' : ''}>
            {quotes.length - priced}
          </strong>
          <em>条</em>
        </div>
        <div className="pur-stat">
          <span>品类</span>
          <strong>{cats.length}</strong>
          <em>个</em>
        </div>
      </div>

      <div className="qt-cats">
        <button
          className={`qt-cat${cat === '全部' ? ' active' : ''}`}
          onClick={() => setCat('全部')}
        >
          全部 {quotes.length}
        </button>
        {cats.map(([name, n]) => (
          <button
            key={name}
            className={`qt-cat${cat === name ? ' active' : ''}`}
            onClick={() => setCat(name)}
          >
            {name} {n}
          </button>
        ))}
      </div>

      <div className="ent-table-wrap">
        <div className="ent-stick-head">
          <table className="ent-table qt-table">
            <colgroup>
              <col style={{ width: 40 }} />
              <col style={{ width: 220 }} />
              <col style={{ width: 160 }} />
              <col style={{ width: 140 }} />
              <col style={{ width: 120 }} />
              <col style={{ width: 110 }} />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th>#</th>
                <th>品名</th>
                <th>规格</th>
                <th>报价原文</th>
                <th>单价</th>
                <th>单位</th>
                <th>品类</th>
              </tr>
            </thead>
          </table>
        </div>
        <table className="ent-table qt-table">
          <colgroup>
            <col style={{ width: 40 }} />
            <col style={{ width: 220 }} />
            <col style={{ width: 160 }} />
            <col style={{ width: 140 }} />
            <col style={{ width: 120 }} />
            <col style={{ width: 110 }} />
            <col />
          </colgroup>
          <tbody>
            {list.length === 0 && (
              <tr>
                <td colSpan={7} className="pur-empty">
                  没搜到。换个词，或点上面的「全部」。
                </td>
              </tr>
            )}
            {list.map((q, i) => (
              <tr key={q.id}>
                <td className="qt-idx">{i + 1}</td>
                <td className="pur-name">{q.product}</td>
                <td>{q.spec}</td>
                <td>{q.rawPrice}</td>
                <td className={`pur-num${q.price === null ? ' qt-na' : ''}`}>
                  {q.price === null ? '待定' : q.price.toFixed(2)}
                </td>
                <td>{q.unit}</td>
                <td className="pur-note">{q.category}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="book-note">
        这张表是只读的，数据来自导入的报价单原件。要改价请改原件后重新导入。
      </div>
    </div>
  )
}