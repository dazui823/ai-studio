import { useCallback, useEffect, useMemo, useState } from 'react'
import type { LoanItem } from '../../main/services/ledger.service'
import { cellNum } from '../src/utils/calc'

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

export default function LoanPanel() {
  const [loans, setLoans] = useState<LoanItem[]>([])
  const [date, setDate] = useState(todayStr())
  const [type, setType] = useState<'借入' | '还款'>('借入')
  const [lender, setLender] = useState('')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [tip, setTip] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    const d = await window.ledgerApi.get()
    setLoans(d.loans ?? [])
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const rows = useMemo(
    () => loans.slice().sort((a, b) => b.date.localeCompare(a.date)),
    [loans]
  )

  const totals = useMemo(() => {
    const borrow = loans.filter((l) => l.type === '借入').reduce((s, l) => s + l.amount, 0)
    const repay = loans.filter((l) => l.type === '还款').reduce((s, l) => s + l.amount, 0)
    return { borrow, repay, owe: borrow - repay }
  }, [loans])

  const byLender = useMemo(() => {
    const map = new Map<string, { borrow: number; repay: number }>()
    for (const l of loans) {
      const cur = map.get(l.lender) ?? { borrow: 0, repay: 0 }
      if (l.type === '借入') cur.borrow += l.amount
      else cur.repay += l.amount
      map.set(l.lender, cur)
    }
    return Array.from(map.entries())
      .map(([name, v]) => ({ name, ...v, owe: v.borrow - v.repay }))
      .sort((a, b) => b.owe - a.owe)
  }, [loans])

  const submit = async () => {
    const errs: string[] = []
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errs.push('日期没选对')
    if (!lender.trim()) errs.push('出借方没填，比如「嘉伟」「父亲花呗」')
    const num = cellNum(amount)
    if (!amount.trim()) errs.push('金额没填')
    else if (num === undefined) errs.push(`金额「${amount.trim()}」算不出数`)
    if (errs.length > 0) {
      setTip(errs.join('；'))
      return
    }

    setSaving(true)
    setTip('')
    try {
      await window.ledgerApi.saveLoan({
        date,
        type,
        lender: lender.trim(),
        amount: num ?? 0,
        note: note.trim() || undefined
      })
      setLender('')
      setAmount('')
      setNote('')
      setTip('')
      await load()
    } catch (e) {
      setTip(`保存失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSaving(false)
    }
  }

  const remove = async (id: string) => {
    const yes = window.confirm('删掉这笔贷款记录？')
    if (!yes) return
    await window.ledgerApi.deleteLoan(id)
    await load()
  }

  return (
    <div className="pur-page">
      <div className="ent-head">
        <div>
          <h2>贷款</h2>
          <p className="ent-sub">
            借进来的、还出去的都在这记。贷款不算营收，单独跟出借方对账。
          </p>
        </div>
      </div>

      <div className="pur-form">
        <label className="pur-field">
          <span>日期</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="pur-field">
          <span>类型</span>
          <select value={type} onChange={(e) => setType(e.target.value as '借入' | '还款')}>
            <option value="借入">借入</option>
            <option value="还款">还款</option>
          </select>
        </label>
        <label className="pur-field pur-field-wide">
          <span>出借方</span>
          <input
            placeholder="如 嘉伟 / 父亲花呗"
            value={lender}
            onChange={(e) => setLender(e.target.value)}
          />
        </label>
        <label className="pur-field">
          <span>金额</span>
          <input
            inputMode="decimal"
            placeholder="0"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit()
            }}
          />
        </label>
        <label className="pur-field pur-field-wide">
          <span>备注</span>
          <input placeholder="可不填" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="pur-form-acts">
          <button className="btn" onClick={() => void submit()} disabled={saving}>
            {saving ? '保存中…' : '记这一笔'}
          </button>
        </div>
      </div>

      {tip && <div className="sd-tip">{tip}</div>}

      <div className="pur-stats">
        <div className="pur-stat">
          <span>累计借入</span>
          <strong>{money(totals.borrow)}</strong>
          <em>{loans.filter((l) => l.type === '借入').length} 笔</em>
        </div>
        <div className="pur-stat">
          <span>累计还款</span>
          <strong>{money(totals.repay)}</strong>
          <em>{loans.filter((l) => l.type === '还款').length} 笔</em>
        </div>
        <div className="pur-stat">
          <span>当前还欠</span>
          <strong className={totals.owe > 0 ? 'pur-owe' : ''}>{money(totals.owe)}</strong>
          <em>借入 − 还款</em>
        </div>
      </div>

      {byLender.length > 0 && (
        <div className="pur-sup">
          <div className="pur-sup-title">按出借方</div>
          <div className="pur-sup-list">
            {byLender.map((b) => (
              <div key={b.name} className="pur-sup-item">
                <span>{b.name}</span>
                <strong>{money(b.owe)}</strong>
                <em>
                  借入 {money(b.borrow)} · 还款 {money(b.repay)}
                </em>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="ent-table-wrap">
        <table className="ent-table pur-table">
          <thead>
            <tr>
              <th>日期</th>
              <th>类型</th>
              <th>出借方</th>
              <th>金额</th>
              <th>备注</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="pur-empty">
                  还没有贷款记录，在上面记一笔。
                </td>
              </tr>
            )}
            {rows.map((l) => (
              <tr key={l.id}>
                <td>{l.date.slice(5)}</td>
                <td>
                  <span className={`pur-tag ${l.type === '借入' ? 'loan-in' : 'loan-out'}`}>{l.type}</span>
                </td>
                <td className="pur-name">{l.lender}</td>
                <td className="pur-num">{money(l.amount)}</td>
                <td className="pur-note">{l.note ?? ''}</td>
                <td className="pur-ops">
                  <button className="pur-link pur-link-del" onClick={() => void remove(l.id)}>
                    删
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}