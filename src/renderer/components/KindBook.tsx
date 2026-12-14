import { useCallback, useEffect, useMemo, useState } from 'react'
import type { OpeningBalance, PayKind, PurchaseItem } from '../../main/services/ledger.service'

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function money(n: number): string {
  const neg = n < 0
  const s = Math.abs(n).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })
  return `${neg ? '-' : ''}¥${s}`
}

interface Row {
  name: string
  kinds: string
  opening: number
  monthAmount: number
  monthSettle: number
  totalAmount: number
  totalSettle: number
  payable: number
  count: number
}

interface Props {
  title: string
  hint: string
  kinds: PayKind[]
  /** 是否显示「上月余欠 / 应付未付」两列（供货商、薪酬用得上） */
  owe: boolean
}

export default function KindBook({ title, hint, kinds, owe }: Props) {
  const [purchases, setPurchases] = useState<PurchaseItem[]>([])
  const [openings, setOpenings] = useState<OpeningBalance[]>([])
  const [keyword, setKeyword] = useState('')
  const [error, setError] = useState('')

  const month = todayStr().slice(0, 7)

  const load = useCallback(async () => {
    try {
      const d = await window.ledgerApi.get()
      setPurchases(d.purchases)
      setOpenings(d.openings)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const rows = useMemo<Row[]>(() => {
    const map = new Map<string, Row>()
    const ensure = (name: string): Row => {
      const cur = map.get(name)
      if (cur) return cur
      const row: Row = {
        name,
        kinds: '',
        opening: 0,
        monthAmount: 0,
        monthSettle: 0,
        totalAmount: 0,
        totalSettle: 0,
        payable: 0,
        count: 0
      }
      map.set(name, row)
      return row
    }

    for (const p of purchases) {
      if (!kinds.includes(p.kind)) continue
      const row = ensure(p.supplier)
      if (!row.kinds.includes(p.kind)) row.kinds = row.kinds ? `${row.kinds}/${p.kind}` : p.kind
      row.totalAmount += p.amount
      row.totalSettle += p.settle
      row.count += 1
      if (p.date.startsWith(month)) {
        row.monthAmount += p.amount
        row.monthSettle += p.settle
      }
    }

    for (const o of openings) {
      if (!kinds.includes(o.kind)) continue
      const row = ensure(o.supplier)
      row.opening += o.amount
    }

    for (const row of map.values()) {
      row.payable = row.opening + row.totalAmount - row.totalSettle
    }

    return Array.from(map.values()).sort((a, b) => b.payable - a.payable || b.monthAmount - a.monthAmount)
  }, [purchases, openings, kinds, month])

  const shown = useMemo(() => {
    const k = keyword.trim()
    return k ? rows.filter((r) => r.name.includes(k)) : rows
  }, [rows, keyword])

  const totals = useMemo(() => {
    return shown.reduce(
      (acc, r) => ({
        opening: acc.opening + r.opening,
        monthAmount: acc.monthAmount + r.monthAmount,
        monthSettle: acc.monthSettle + r.monthSettle,
        totalAmount: acc.totalAmount + r.totalAmount,
        totalSettle: acc.totalSettle + r.totalSettle,
        payable: acc.payable + r.payable
      }),
      { opening: 0, monthAmount: 0, monthSettle: 0, totalAmount: 0, totalSettle: 0, payable: 0 }
    )
  }, [shown])

  return (
    <div className="pur-page">
      <div className="ent-head">
        <div>
          <h2>{title}</h2>
          <p className="ent-sub">{hint}</p>
        </div>
        <div className="ent-actions">
          <input
            className="book-month"
            placeholder="搜名字"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
      </div>

      {error && <div className="chat-warn">⚠ {error}</div>}

      <div className="kb-stats">
        <div className="pur-stat">
          <span>本月金额</span>
          <strong>{money(totals.monthAmount)}</strong>
          <em>{rows.length} 个对象</em>
        </div>
        <div className="pur-stat">
          <span>本月已结</span>
          <strong>{money(totals.monthSettle)}</strong>
          <em>付出去的钱</em>
        </div>
        <div className="pur-stat">
          <span>累计金额</span>
          <strong>{money(totals.totalAmount)}</strong>
          <em>全部月份</em>
        </div>
        {owe && (
          <>
            <div className="pur-stat">
              <span>上月余欠</span>
              <strong>{money(totals.opening)}</strong>
              <em>结转过来的</em>
            </div>
            <div className="pur-stat">
              <span>应付未付</span>
              <strong className={totals.payable > 0 ? 'pur-owe' : ''}>{money(totals.payable)}</strong>
              <em>余欠 + 累计 − 已结</em>
            </div>
          </>
        )}
      </div>

      <div className="ent-table-wrap">
        <table className="ent-table pur-table">
          <thead>
            <tr>
              <th>名称</th>
              {owe && <th>上月余欠</th>}
              <th>本月金额</th>
              <th>本月已结</th>
              <th>累计金额</th>
              <th>累计已结</th>
              {owe && <th>应付未付</th>}
              <th>笔数</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={owe ? 8 : 6} className="pur-empty">
                  这里还没有数据。
                </td>
              </tr>
            )}
            {shown.map((r) => (
              <tr key={r.name}>
                <td className="pur-name">{r.name}</td>
                {owe && <td className="pur-num">{r.opening ? money(r.opening) : '—'}</td>}
                <td className="pur-num">{r.monthAmount ? money(r.monthAmount) : '—'}</td>
                <td className="pur-num">{r.monthSettle ? money(r.monthSettle) : '—'}</td>
                <td className="pur-num">{r.totalAmount ? money(r.totalAmount) : '—'}</td>
                <td className="pur-num">{r.totalSettle ? money(r.totalSettle) : '—'}</td>
                {owe && (
                  <td className={`pur-num${r.payable > 0 ? ' kb-owe' : ''}`}>
                    {r.payable ? money(r.payable) : '—'}
                  </td>
                )}
                <td className="pur-num">{r.count}</td>
              </tr>
            ))}
          </tbody>
          {shown.length > 0 && (
            <tfoot>
              <tr>
                <td className="pur-foot-label">合计（{shown.length} 个）</td>
                {owe && <td className="pur-num">{money(totals.opening)}</td>}
                <td className="pur-num">{money(totals.monthAmount)}</td>
                <td className="pur-num">{money(totals.monthSettle)}</td>
                <td className="pur-num">{money(totals.totalAmount)}</td>
                <td className="pur-num">{money(totals.totalSettle)}</td>
                {owe && <td className="pur-num pur-owe">{money(totals.payable)}</td>}
                <td className="pur-num">{shown.reduce((s, r) => s + r.count, 0)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <div className="book-note">
        {owe
          ? '应付未付 = 上月余欠 + 累计金额 − 累计已结。这是对账口径，和成本口径分开看。'
          : '只统计本页对应口径的流水，进货走「供货商」页。'}
      </div>
    </div>
  )
}