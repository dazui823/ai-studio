import { useEffect, useMemo, useState } from 'react'
import type { PurchaseItem, QuoteItem } from '../../main/services/ledger.service'
import { cellNum } from '../src/utils/calc'
import { parsePurchaseText } from '../src/utils/purchase-parse'

const KINDS = ['食材', '酒水', '餐具', '消耗', '工资'] as const
type Kind = (typeof KINDS)[number]

interface Props {
  open: boolean
  /** 传了就是改这笔，不传是新增 */
  initial?: PurchaseItem | null
  /** 当前月份，一句话记账没写日期时用它补 */
  month: string
  onClose: () => void
  onSaved: (text: string) => void
}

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

export default function PurchaseDialog({ open, initial, month, onClose, onSaved }: Props) {
  const [date, setDate] = useState(todayStr())
  const [supplier, setSupplier] = useState('')
  const [kind, setKind] = useState<Kind>('食材')
  const [amount, setAmount] = useState('')
  const [settle, setSettle] = useState('')
  const [note, setNote] = useState('')
  const [product, setProduct] = useState('')
  const [subKind, setSubKind] = useState('')
  const [matchNote, setMatchNote] = useState('')
  const [quotes, setQuotes] = useState<QuoteItem[]>([])
  const [suppliers, setSuppliers] = useState<string[]>([])
  const [quick, setQuick] = useState('')
  const [quickMsg, setQuickMsg] = useState('')
  const [tip, setTip] = useState('')
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState('')

  const editing = Boolean(initial)

  useEffect(() => {
    if (!open) return
    setDone('')
    setTip('')
    setQuick('')
    setQuickMsg('')
    if (initial) {
      setDate(initial.date)
      setSupplier(initial.supplier)
      setKind((KINDS.includes(initial.kind as Kind) ? initial.kind : '食材') as Kind)
      setAmount(initial.amount ? String(initial.amount) : '')
      setSettle(initial.settle ? String(initial.settle) : '')
      setNote(initial.note ?? '')
      setProduct(initial.product ?? '')
      setSubKind(initial.subKind ?? '')
      setMatchNote('')
    } else {
      setDate(todayStr())
      setSupplier('')
      setKind('食材')
      setAmount('')
      setSettle('')
      setNote('')
      setProduct('')
      setSubKind('')
      setMatchNote('')
    }
    void window.ledgerApi.suppliers().then(setSuppliers)
    void window.ledgerApi.get().then((d) => setQuotes(d.quotes))
  }, [open, initial])

  /** 报价表里的商品名 → 品类，用来录单时自动认小类 */
  const quoteMap = useMemo(() => {
    const m = new Map<string, string>()
    for (const q of quotes) {
      const name = (q.product ?? '').trim()
      const cat = (q.category ?? '').trim()
      if (!name || !cat || m.has(name)) continue
      m.set(name, cat)
    }
    return m
  }, [quotes])

  const productNames = useMemo(() => Array.from(quoteMap.keys()), [quoteMap])

  /** 小类候选：报价表里出现过的品类。「散户」是报价表里的脏数据，不是品类，剔掉 */
  const subKindOptions = useMemo(() => {
    const set = new Set<string>()
    quoteMap.forEach((cat) => {
      if (cat && cat !== '散户') set.add(cat)
    })
    return Array.from(set)
  }, [quoteMap])

  /**
   * 商品名 → 品类。精确优先；认不出再模糊（互相包含），字数太少不模糊免得乱配。
   * 我们只要品类，所以候选商品的品类全一样时，不用纠结具体是哪一个。
   */
  const resolveProduct = (text: string): { cat: string; note: string } => {
    const t = text.trim()
    if (!t) return { cat: '', note: '' }

    const exact = quoteMap.get(t)
    if (exact) return { cat: exact, note: `归类：${exact}` }

    if (t.length < 2) return { cat: '', note: '再多打一个字才能认' }

    const cands: { name: string; cat: string }[] = []
    quoteMap.forEach((cat, name) => {
      // 商品名包含输入（「冻」→「冻虾仁」）；或者输入包含商品名（「大白菜」→「白菜」），
      // 后者要求商品名至少两个字，免得单字商品把什么词都吞了
      if (name.includes(t)) cands.push({ name, cat })
      else if (name.length >= 2 && t.includes(name)) cands.push({ name, cat })
    })
    if (cands.length === 0) return { cat: '', note: '报价表里没这个商品，点输入框从下拉里选一个' }

    const rank = (n: string) => (n.endsWith(t) ? 0 : n.startsWith(t) ? 1 : 2)
    cands.sort((a, b) => rank(a.name) - rank(b.name) || a.name.length - b.name.length)

    const top = cands[0]
    const cats = new Set(cands.map((c) => c.cat))
    const tail = cats.size > 1 ? `（另有 ${cats.size - 1} 个别的类）` : ''
    return { cat: top.cat, note: `归类：${top.cat} · 对应「${top.name}」${tail}` }
  }

  const amountNum = useMemo(() => cellNum(amount), [amount])
  const settleNum = useMemo(() => cellNum(settle), [settle])

  const submit = async () => {
    const errs: string[] = []
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errs.push('日期没选对，点一下日期框重选')
    if (!supplier.trim()) errs.push('供货商没填，从下拉里选一个或者直接打名字')
    if (!amount.trim() && !settle.trim()) errs.push('进货金额和结算金额至少填一个')
    if (amount.trim() && amountNum === undefined) {
      errs.push(`进货金额「${amount.trim()}」算不出数，只能填数字和 + - * /`)
    }
    if (settle.trim() && settleNum === undefined) {
      errs.push(`结算金额「${settle.trim()}」算不出数，只能填数字和 + - * /`)
    }
    if (errs.length > 0) {
      setTip(errs.join('；'))
      return
    }

    setSaving(true)
    setTip('')
    try {
      const saved = await window.ledgerApi.savePurchase({
        id: initial?.id,
        date,
        kind,
        supplier: supplier.trim(),
        amount: amountNum ?? 0,
        settle: settleNum ?? 0,
        note: note.trim() || undefined,
        product: product.trim(),
        subKind
      })
      setDone(`${saved.date} · ${saved.supplier} 已记：进货 ${money(saved.amount)}、结算 ${money(saved.settle)}`)
      onSaved(`${saved.date} ${saved.supplier} 已记入供货商账`)
    } catch (e) {
      setTip(`保存失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSaving(false)
    }
  }

  const quickSubmit = async () => {
    const res = parsePurchaseText(quick, month)
    if (res.items.length === 0) {
      setTip(res.errors.length > 0 ? res.errors.join('；') : '换个写法，比如「12.10 李强1000元」')
      return
    }
    setSaving(true)
    setTip('')
    try {
      const rows = await window.ledgerApi.savePurchaseBatch(
        res.items.map((i) => ({
          date: i.date,
          kind: i.kind,
          supplier: i.supplier,
          amount: i.amount,
          settle: i.settle,
          note: i.note || undefined
        }))
      )
      const byDate = new Map<string, { amount: number; settle: number }>()
      for (const i of res.items) {
        const cur = byDate.get(i.date) ?? { amount: 0, settle: 0 }
        cur.amount += i.amount
        cur.settle += i.settle
        byDate.set(i.date, cur)
      }
      const parts: string[] = []
      byDate.forEach((v, d) => {
        const bits: string[] = []
        if (v.amount) bits.push(`进货 ${money(v.amount)}`)
        if (v.settle) bits.push(`结算 ${money(v.settle)}`)
        parts.push(`${d.slice(5)} ${bits.join(' / ')}`)
      })
      setQuickMsg(`已记 ${rows.length} 笔 · ${parts.join('；')}`)
      setQuick('')
      if (res.errors.length > 0) setTip(`这几处没看懂：${res.errors.join('；')}`)
      onSaved(`已记 ${rows.length} 笔进货/结算`)
    } catch (e) {
      setTip(`记账失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSaving(false)
    }
  }

  if (!open) return null

  return (
    <div className="sd-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sd-box" role="dialog" aria-modal="true">
        <div className="sd-head">
          <div>
            <div className="sd-title">{editing ? '改进货这一笔' : '记一笔进货'}</div>
            <div className="sd-sub">
              进货金额是成本口径，结算金额是付给供货商的钱，两个分开记
            </div>
          </div>
          <button className="sd-x" onClick={onClose} title="关闭">
            ✕
          </button>
        </div>

        <div className="sd-body">
          {!editing && (
            <div className="sd-card">
              <div className="sd-card-title">一句话记账（多笔用逗号隔开）</div>
              <div className="pur-quick-row">
                <input
                  value={quick}
                  placeholder="12.10 李强1000元    /    12.11结算：电费300，日杂百货50"
                  onChange={(e) => {
                    setQuick(e.target.value)
                    setQuickMsg('')
                    setTip('')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void quickSubmit()
                  }}
                />
                <button className="btn" onClick={() => void quickSubmit()} disabled={saving || !quick.trim()}>
                  记进去
                </button>
              </div>
              <div className="sd-flow-note">
                不写「结算/付/还」，一律按进货记；写了才算付款。
              </div>
              {quickMsg && <div className="pur-quick-msg">{quickMsg}</div>}
            </div>
          )}

          <div className="sd-grid2">
            <label className="sd-f">
              <span>日期</span>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="sd-f">
              <span>品类</span>
              <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
                {KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </label>
            <label className="sd-f sd-span2">
              <span>供货商</span>
              <input
                list="pur-dlg-suppliers"
                placeholder="选或直接打"
                value={supplier}
                onChange={(e) => setSupplier(e.target.value)}
              />
              <datalist id="pur-dlg-suppliers">
                {suppliers.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </label>
            <label className="sd-f sd-span2">
              <span>商品</span>
              <input
                list="pur-dlg-products"
                placeholder="打商品名，自动认品类（可不填）"
                value={product}
                onChange={(e) => {
                  const v = e.target.value
                  setProduct(v)
                  const r = resolveProduct(v)
                  setSubKind(r.cat)
                  setMatchNote(r.note)
                }}
              />
              <datalist id="pur-dlg-products">
                {productNames.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
              {(product.trim() !== '' || subKind !== '') && (
                <div className="sd-subkind-row">
                  <em className="sd-hint">
                    {product.trim()
                      ? matchNote || (subKind ? `归类：${subKind}` : '报价表里没这个商品，从右边选一个')
                      : ''}
                  </em>
                  <select
                    value={subKind}
                    title="自动认错了就手动改"
                    onChange={(e) => {
                      const v = e.target.value
                      setSubKind(v)
                      setMatchNote(v ? `手动指定：${v}` : '')
                    }}
                  >
                    <option value="">不归类</option>
                    {subKindOptions.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </label>
            <label className="sd-f">
              <span>进货金额</span>
              <input
                inputMode="decimal"
                placeholder="成本口径"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            <label className="sd-f">
              <span>结算金额</span>
              <input
                inputMode="decimal"
                placeholder="付了多少"
                value={settle}
                onChange={(e) => setSettle(e.target.value)}
              />
            </label>
            <label className="sd-f sd-span2">
              <span>备注</span>
              <input placeholder="可不填" value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          </div>

          {tip && <div className="sd-tip">{tip}</div>}
          {done && <div className="sd-done">{done}</div>}
        </div>

        <div className="sd-foot">
          <button className="btn btn-ghost" onClick={onClose} disabled={saving}>
            {done ? '关掉' : '取消'}
          </button>
          <button className="btn" onClick={() => void submit()} disabled={saving}>
            {saving ? '保存中…' : editing ? '保存修改' : '记这一笔'}
          </button>
        </div>
      </div>
    </div>
  )
}