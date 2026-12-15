import { useEffect, useMemo, useState } from 'react'
import type { OpeningBalance, PayKind, PurchaseItem } from '../../main/services/ledger.service'
import PurchaseDialog from './PurchaseDialog'
import LedgerPanel from './LedgerPanel'


function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function money(n: number): string {
  return n.toFixed(2)
}

function cell(n: number): string {
  return Math.abs(n) < 0.005 ? '—' : money(n)
}

interface SupplierStat {
  amount: number
  settle: number
  payable: number
}

interface Props {
  /** 这一页管哪些品类 */
  kinds: readonly PayKind[]
  title: string
  hint: string
  /** 金额的叫法：供货商页是「进货」，消耗成本页是「费用」 */
  word?: string
  /** 明细表第二列表头：供货商 / 科目 */
  nameLabel?: string
  /** 这个页面上不认的名字，列表和合计都跳过（消耗成本页用来藏掉「工资」） */
  hiddenNames?: readonly string[]
  /** 页脚挂不挂「跟支出表对一次」。只有供货商页用得上 */
  showExpenseSync?: boolean
}

export default function PurchasePanel({
  kinds,
  title,
  hint,
  word = '进货',
  nameLabel = '供货商',
  hiddenNames = [],
  showExpenseSync = false
}: Props) {
  const [month, setMonth] = useState(todayStr().slice(0, 7))
  const [items, setItems] = useState<PurchaseItem[]>([])
  const [openings, setOpenings] = useState<OpeningBalance[]>([])
  const [dlgOpen, setDlgOpen] = useState(false)
  const [editing, setEditing] = useState<PurchaseItem | null>(null)
  const [banner, setBanner] = useState('')
  const [rankAll, setRankAll] = useState(false)
  const [dialog, setDialog] = useState<{ title: string; lines: string[]; onOk?: () => void } | null>(
    null
  )

  const load = async () => {
    const data = await window.ledgerApi.get()
    setItems(data.purchases)
    setOpenings(data.openings)
  }

  /** 只改备注：整条原样传回去，金额和来源都不动 */
  const saveNote = async (it: PurchaseItem, note: string) => {
    try {
      await window.ledgerApi.savePurchase({
        id: it.id,
        date: it.date,
        kind: it.kind,
        supplier: it.supplier,
        amount: it.amount,
        settle: it.settle,
        note,
        source: it.source
      })
      await load()
    } catch (e) {
      setBanner(`备注没存上：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  /** 只统计本页负责的品类，并且跳过本页不认的名字（工资归薪酬页管） */
  const scoped = useMemo(() => {
    const hide = new Set(hiddenNames)
    return items.filter(
      (i) => (kinds as readonly string[]).includes(i.kind) && !hide.has(i.supplier.trim())
    )
  }, [items, kinds, hiddenNames])

  const monthItems = useMemo(
    () =>
      scoped
        .filter((i) => i.date.startsWith(month))
        .slice()
        .sort((a, b) => (a.date === b.date ? b.updatedAt - a.updatedAt : b.date.localeCompare(a.date))),
    [scoped, month]
  )

  const sums = useMemo(() => {
    const amount = monthItems.reduce((s, i) => s + i.amount, 0)
    const settle = monthItems.reduce((s, i) => s + i.settle, 0)
    return { amount, settle, unpaid: amount - settle, count: monthItems.length }
  }, [monthItems])

  /** 今天这一天的发生额和已结额。只有正在看当前月份时才有意义 */
  const todaySums = useMemo(() => {
    const t = todayStr()
    const list = scoped.filter((i) => i.date === t)
    return {
      amount: list.reduce((s, i) => s + i.amount, 0),
      settle: list.reduce((s, i) => s + i.settle, 0),
      count: list.length
    }
  }, [scoped])

  /** 看的是不是当前月份。翻到历史月份时不显示「今天」，免得跟当月合计打架 */
  const isCurMonth = month === todayStr().slice(0, 7)

  /** 全部月份累计：账上到底还欠多少、一共付了多少 */
  const totals = useMemo(() => {
    const amount = scoped.reduce((s, i) => s + i.amount, 0)
    const settle = scoped.reduce((s, i) => s + i.settle, 0)
    return { amount, settle, unpaid: amount - settle }
  }, [scoped])

  /** 每个供货商：当月进货、当月结算、应付未付（= 上月余欠 + 累计进货 − 累计结算） */
  const supplierStat = useMemo(() => {
    const map = new Map<string, SupplierStat>()
    const ensure = (name: string): SupplierStat => {
      const cur = map.get(name)
      if (cur) return cur
      const row: SupplierStat = { amount: 0, settle: 0, payable: 0 }
      map.set(name, row)
      return row
    }

    for (const i of scoped) {
      const row = ensure(i.supplier)
      row.payable += i.amount - i.settle
      if (i.date.startsWith(month)) {
        row.amount += i.amount
        row.settle += i.settle
      }
    }
    for (const o of openings) {
      if (!(kinds as readonly string[]).includes(o.kind)) continue
      if (hiddenNames.includes(o.supplier.trim())) continue
      ensure(o.supplier).payable += o.amount
    }
    return map
  }, [scoped, openings, month, kinds, hiddenNames])

  /** 每个供货商在明细表里的第一条（用来只显示一次当月合计） */
  const firstRowOf = useMemo(() => {
    const map = new Map<string, string>()
    for (const it of monthItems) {
      if (!map.has(it.supplier)) map.set(it.supplier, it.id)
    }
    return map
  }, [monthItems])

  const bySupplier = useMemo(() => {
    const map = new Map<string, { amount: number; settle: number; count: number }>()
    for (const i of monthItems) {
      const cur = map.get(i.supplier) ?? { amount: 0, settle: 0, count: 0 }
      cur.amount += i.amount
      cur.settle += i.settle
      cur.count += 1
      map.set(i.supplier, cur)
    }
    return Array.from(map.entries()).map(([name, v]) => ({ name, ...v }))
  }, [monthItems])

  const amountRank = useMemo(
    () => bySupplier.slice().sort((a, b) => b.amount - a.amount).filter((s) => s.amount > 0),
    [bySupplier]
  )

  const settleRank = useMemo(
    () => bySupplier.slice().sort((a, b) => b.settle - a.settle).filter((s) => s.settle > 0),
    [bySupplier]
  )

  const byKind = useMemo(() => {
    const map = new Map<string, number>()
    for (const i of monthItems) map.set(i.kind, (map.get(i.kind) ?? 0) + i.amount)
    return kinds.map((k) => ({ kind: k, amount: map.get(k) ?? 0 })).filter((x) => x.amount !== 0)
  }, [monthItems, kinds])

  const shiftMonth = (delta: number) => {
    const [y, m] = month.split('-').map(Number)
    const d = new Date(y, m - 1 + delta, 1)
    setMonth(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}`)
  }

  const openNew = () => {
    setEditing(null)
    setDlgOpen(true)
  }

  const openEdit = (it: PurchaseItem) => {
    setEditing(it)
    setDlgOpen(true)
  }

  const removeRow = (it: PurchaseItem) => {
    setDialog({
      title: '删掉这笔？',
      lines: [
        `${it.date} · ${it.supplier} · ${it.kind} · ${word} ${money(it.amount)}`,
        '删了就只能重新录一遍。'
      ],
      onOk: async () => {
        await window.ledgerApi.deletePurchase(it.id)
        await load()
      }
    })
  }

  const rankLimit = rankAll ? 999 : 12
  const amountMax = amountRank[0]?.amount ?? 1
  const settleMax = settleRank[0]?.settle ?? 1
  const amountShown = amountRank.slice(0, rankLimit)
  const settleShown = settleRank.slice(0, rankLimit)
  /** 双栏排，每栏最多 6 家 */
  const amountRows = Math.max(1, Math.ceil(amountShown.length / 2))
  const settleRows = Math.max(1, Math.ceil(settleShown.length / 2))

  return (
    <div className="pur-page">
      <div className="ent-head">
        <div>
          <h2>{title}</h2>
          <p className="ent-sub">{hint}</p>
        </div>
        <div className="ent-actions">
          <button className="btn btn-ghost" onClick={() => shiftMonth(-1)}>
            上月
          </button>
          <span className="ent-month">{month}</span>
          <button className="btn btn-ghost" onClick={() => shiftMonth(1)}>
            下月
          </button>
          <button className="btn btn-ghost" onClick={() => setMonth(todayStr().slice(0, 7))}>
            回到本月
          </button>
          <span className="ledger-dir-note">写回支出表用页面下方的「跟支出表对一次」</span>
          <button className="btn" onClick={openNew}>
            ＋ 记一笔
          </button>
        </div>
      </div>

      {banner && (
        <div className="book-banner">
          <span>{banner}</span>
          <button className="book-banner-x" onClick={() => setBanner('')}>
            ✕
          </button>
        </div>
      )}

      <div className="pur-stats">
        {isCurMonth && (
          <div className="pur-stat pur-stat-today">
            <span>今日{word}</span>
            <strong>{money(todaySums.amount)}</strong>
            <em>
              已结 {money(todaySums.settle)} · {todaySums.count} 笔
            </em>
          </div>
        )}
        <div className="pur-stat">
          <span>本月{word}</span>
          <strong>{money(sums.amount)}</strong>
          <em>{sums.count} 笔</em>
        </div>
        <div className="pur-stat">
          <span>本月已结算</span>
          <strong>{money(sums.settle)}</strong>
          <em>{sums.amount ? `${((sums.settle / sums.amount) * 100).toFixed(0)}% 已付` : '—'}</em>
        </div>
        <div className="pur-stat">
          <span>本月新增未结</span>
          <strong className={sums.unpaid > 0 ? 'pur-owe' : ''}>{money(sums.unpaid)}</strong>
          <em>{word} − 结算</em>
        </div>
        <div className="pur-stat">
          <span>累计已付</span>
          <strong>{money(totals.settle)}</strong>
          <em>发生 {money(totals.amount)}</em>
        </div>
        <div className="pur-stat">
          <span>累计未结</span>
          <strong className={totals.unpaid > 0 ? 'pur-owe' : ''}>{money(totals.unpaid)}</strong>
          <em>不含上月余欠</em>
        </div>
        {kinds.length > 1 && (
          <div className="pur-stat pur-stat-kinds">
            <span>本月品类构成</span>
            <div className="pur-kinds">
              {byKind.length === 0 && <em>本月还没记</em>}
              {byKind.map((k) => (
                <i key={k.kind}>
                  {k.kind} {money(k.amount)}
                </i>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="rank-wrap">
        <div className="rank-card">
          <div className="rank-title">
            本月{word}总额榜
            <span>{amountRank.length} 个</span>
          </div>
          {amountRank.length === 0 && <div className="rank-empty">本月还没记{word}</div>}
          <div
            className="rank-grid"
            style={{ gridTemplateRows: `repeat(${amountRows}, auto)` }}
          >
            {amountShown.map((s, i) => (
              <div className="rank-row" key={s.name}>
                <span className="rank-no">{i + 1}</span>
                <span className="rank-name">{s.name}</span>
                <div className="rank-bar">
                  <i style={{ width: `${Math.max(2, (s.amount / amountMax) * 100)}%` }} />
                </div>
                <b className="rank-val">{money(s.amount)}</b>
              </div>
            ))}
          </div>
        </div>

        <div className="rank-card">
          <div className="rank-title">
            本月结算总额榜
            <span>{settleRank.length} 个</span>
          </div>
          {settleRank.length === 0 && <div className="rank-empty">本月还没结算</div>}
          <div
            className="rank-grid"
            style={{ gridTemplateRows: `repeat(${settleRows}, auto)` }}
          >
            {settleShown.map((s, i) => (
              <div className="rank-row" key={s.name}>
                <span className="rank-no">{i + 1}</span>
                <span className="rank-name">{s.name}</span>
                <div className="rank-bar rank-bar-settle">
                  <i style={{ width: `${Math.max(2, (s.settle / settleMax) * 100)}%` }} />
                </div>
                <b className="rank-val">{money(s.settle)}</b>
              </div>
            ))}
          </div>
        </div>
      </div>

      {(amountRank.length > 12 || settleRank.length > 12) && (
        <button className="rank-more" onClick={() => setRankAll((v) => !v)}>
          {rankAll ? '收起，只看前 12' : '看全部'}
        </button>
      )}

      <div className="ent-table-wrap">
        <div className="ent-stick-head">
          <table className="ent-table pur-table">
            <colgroup>
              <col style={{ width: 92 }} />
              <col style={{ width: 132 }} />
              <col style={{ width: 76 }} />
              <col style={{ width: 100 }} />
              <col style={{ width: 100 }} />
              <col style={{ width: 100 }} />
              <col style={{ width: 104 }} />
              <col style={{ width: 104 }} />
              <col />
              <col style={{ width: 96 }} />
            </colgroup>
            <thead>
              <tr>
                <th>日期</th>
                <th>{nameLabel}</th>
                <th>品类</th>
                <th>{word}</th>
                <th>结算</th>
                <th>未结</th>
                <th>当月{word}</th>
                <th>当月结算</th>
                <th>备注</th>
                <th>操作</th>
              </tr>
            </thead>
          </table>
        </div>
        <table className="ent-table pur-table">
          <colgroup>
            <col style={{ width: 92 }} />
            <col style={{ width: 132 }} />
            <col style={{ width: 76 }} />
            <col style={{ width: 100 }} />
            <col style={{ width: 100 }} />
            <col style={{ width: 100 }} />
            <col style={{ width: 104 }} />
            <col style={{ width: 104 }} />
            <col />
            <col style={{ width: 96 }} />
          </colgroup>
          <tbody>
            {monthItems.length === 0 && (
              <tr>
                <td colSpan={10} className="pur-empty">
                  这个月还没记{word}，点右上角「＋ 记一笔」
                </td>
              </tr>
            )}
            {monthItems.map((it) => {
              const first = firstRowOf.get(it.supplier) === it.id
              const stat = supplierStat.get(it.supplier)
              return (
                <tr key={it.id} className={editing?.id === it.id && dlgOpen ? 'pur-editing' : ''}>
                  <td>{it.date.slice(5)}</td>
                  <td className="pur-name">{it.supplier}</td>
                  <td>
                    <span className={`pur-tag pur-tag-${it.kind}`}>{it.kind}</span>
                  </td>
                  <td className="pur-num">{it.amount ? money(it.amount) : '—'}</td>
                  <td className="pur-num">{it.settle ? money(it.settle) : '—'}</td>
                  <td className="pur-num">{it.amount - it.settle > 0 ? money(it.amount - it.settle) : '—'}</td>
                  <td className="pur-num pur-mstat">{first && stat ? cell(stat.amount) : ''}</td>
                  <td className="pur-num pur-mstat">{first && stat ? cell(stat.settle) : ''}</td>
                  <td className="pur-note">
                    <input
                      className="pur-note-input"
                      defaultValue={it.note ?? ''}
                      placeholder="点这填"
                      title={it.note ?? ''}
                      onBlur={(e) => {
                        const v = e.target.value.trim()
                        if (v === (it.note ?? '')) return
                        void saveNote(it, v)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                        if (e.key === 'Escape') {
                          e.currentTarget.value = it.note ?? ''
                          e.currentTarget.blur()
                        }
                      }}
                    />
                  </td>
                  <td className="pur-ops">
                    <button className="pur-link" onClick={() => openEdit(it)}>
                      改
                    </button>
                    <button className="pur-link pur-link-del" onClick={() => removeRow(it)}>
                      删
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
          {monthItems.length > 0 && (
            <tfoot>
              <tr>
                <td className="pur-foot-label" colSpan={3}>
                  本月合计（{sums.count} 笔）
                </td>
                <td className="pur-num">{money(sums.amount)}</td>
                <td className="pur-num">{money(sums.settle)}</td>
                <td className="pur-num">{money(sums.unpaid)}</td>
                <td colSpan={4} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <div className="book-note">
        当月{word} / 当月结算只显示在每个{nameLabel}的第一条上，其余行留空。
        备注点一下就能填，点别处自动保存。
      </div>

      <PurchaseDialog
        open={dlgOpen}
        initial={editing}
        month={month}
        word={word}
        nameLabel={nameLabel}
        kinds={kinds}
        showProduct={kinds.includes('食材')}
        hideNames={hiddenNames}
        onClose={() => setDlgOpen(false)}
        onSaved={(text) => {
          setBanner(text)
          void load()
        }}
      />

      {dialog && (
        <div className="ent-mask" onClick={() => setDialog(null)}>
          <div className="ent-dialog warn" onClick={(e) => e.stopPropagation()}>
            <h3>{dialog.title}</h3>
            <ul>
              {dialog.lines.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
            <div className="ent-dialog-foot">
              <button className="btn btn-ghost" onClick={() => setDialog(null)}>
                取消
              </button>
              <button
                className="btn"
                onClick={() => {
                  const fn = dialog.onOk
                  setDialog(null)
                  if (fn) void fn()
                }}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      )}

      {showExpenseSync && (
        <div className="ent-sync">
          <div className="ent-sync-title">跟支出表对一次（可选）</div>
          <LedgerPanel focus="expense" />
        </div>
      )}

    </div>
  )
}
