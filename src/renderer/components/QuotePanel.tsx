import { useEffect, useMemo, useState } from 'react'
import type { QuoteRecord } from '../../main/services/quote.service'
import { QUOTE_CATEGORIES, guessQuoteCategory } from '../../main/services/quote.category'
import LedgerPanel from './LedgerPanel'

function todayStr(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function money(n: number): string {
  return n.toFixed(2)
}

interface LatestRow {
  supplier: string
  price: number
  date: string
  /** 跟这家上一次报的比，涨了多少。第一次报价为 null */
  delta: number | null
  freight: boolean
  id: string
}

interface GroupRow {
  key: string
  name: string
  category: string
  unit: string
  spec: string
  /** 每家供货商的最新一条，按价格从低到高 */
  latest: LatestRow[]
  min: number
  max: number
  lastDate: string
}

interface Draft {
  id?: string
  name: string
  category: string
  unit: string
  spec: string
  supplier: string
  price: string
  date: string
  freight: boolean
  note: string
}

function blankDraft(): Draft {
  return {
    name: '',
    category: '',
    unit: '',
    spec: '',
    supplier: '',
    price: '',
    date: todayStr(),
    freight: false,
    note: ''
  }
}

/** 品类小标签，九类各一个色，扫一眼能分清哪堆是哪堆 */
function CatTag({ cat }: { cat: string }) {
  if (!cat) return <span className="qt-cat qt-cat-none">未分类</span>
  return (
    <span className="qt-cat" data-qcat={cat}>
      {cat}
    </span>
  )
}

export default function QuotePanel() {
  const [items, setItems] = useState<QuoteRecord[]>([])
  const [kw, setKw] = useState('')
  /** 品类筛选，空串＝全部 */
  const [cat, setCat] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** 品名|单位 → 固定从哪家进。取价先认这个，没钉才比价取最低 */
  const [pinned, setPinned] = useState<Record<string, string>>({})

  useEffect(() => {
    void window.quoteApi.get().then((d) => {
      setItems(d.items)
      setPinned(d.pinned ?? {})
    })
  }, [])

  /** 点供货商标签＝以后固定从他家买，再点一次取消 */
  const togglePin = async (name: string, unit: string, supplier: string): Promise<void> => {
    const key = `${name}|${unit}`
    const next = pinned[key] === supplier ? '' : supplier
    try {
      const d = await window.quoteApi.pin(name, unit, next)
      setItems(d.items)
      setPinned(d.pinned ?? {})
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /** 按「品名 + 规格」成组，每组里每个供货商只留最新一条，用来比价 */
  const groups = useMemo<GroupRow[]>(() => {
    const byKey = new Map<string, QuoteRecord[]>()
    for (const q of items) {
      // 单位不同就不能直接比：100 元/件 和 100 元/斤 是两码事
      const k = `${q.name}|${q.unit}|${q.spec}`
      const arr = byKey.get(k)
      if (arr) arr.push(q)
      else byKey.set(k, [q])
    }

    const rows: GroupRow[] = []
    for (const [key, list] of byKey) {
      const bySup = new Map<string, QuoteRecord[]>()
      for (const q of list) {
        const arr = bySup.get(q.supplier)
        if (arr) arr.push(q)
        else bySup.set(q.supplier, [q])
      }

      const latest: LatestRow[] = []
      for (const [supplier, arr] of bySup) {
        arr.sort((a, b) =>
          a.date === b.date ? a.updatedAt - b.updatedAt : a.date.localeCompare(b.date)
        )
        const last = arr[arr.length - 1]
        const prev = arr.length > 1 ? arr[arr.length - 2] : null
        latest.push({
          supplier,
          price: last.price,
          date: last.date,
          delta: prev ? Number((last.price - prev.price).toFixed(2)) : null,
          freight: last.freight,
          id: last.id
        })
      }
      latest.sort((a, b) => a.price - b.price)

      const prices = latest.map((x) => x.price)
      // 同品名改过品类的话，以最近录的那条为准
      const newest = list.reduce((a, b) =>
        a.date === b.date ? (a.updatedAt > b.updatedAt ? a : b) : a.date > b.date ? a : b
      )
      rows.push({
        key,
        name: list[0].name,
        category: newest.category || guessQuoteCategory(newest.name),
        unit: list[0].unit,
        spec: list[0].spec,
        latest,
        min: Math.min(...prices),
        max: Math.max(...prices),
        lastDate: latest.reduce((m, x) => (x.date > m ? x.date : m), '')
      })
    }
    rows.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    return rows
  }, [items])

  const shownGroups = useMemo(() => {
    const k = kw.trim()
    const catMatch = (c: string): boolean =>
      !cat || (cat === '__none' ? !c : c === cat)
    return groups.filter((g) => {
      if (!catMatch(g.category)) return false
      if (!k) return true
      return (
        g.name.includes(k) ||
        g.category.includes(k) ||
        g.unit.includes(k) ||
        g.spec.includes(k) ||
        g.latest.some((x) => x.supplier.includes(k))
      )
    })
  }, [groups, kw, cat])

  const stats = useMemo(() => {
    const monthKey = todayStr().slice(0, 7)
    const suppliers = new Set(items.map((i) => i.supplier))
    const monthCount = items.filter((i) => i.date.startsWith(monthKey)).length
    const diffGroups = groups.filter((g) => g.max > g.min).length
    const uncat = groups.filter((g) => !g.category).length
    return {
      names: groups.length,
      suppliers: suppliers.size,
      monthCount,
      diffGroups,
      uncat
    }
  }, [items, groups])

  const detail = useMemo(() => {
    const k = kw.trim()
    const catMatch = (c: string): boolean =>
      !cat || (cat === '__none' ? !c : c === cat)
    return items
      .filter((i) => {
        if (!catMatch(i.category || guessQuoteCategory(i.name))) return false
        return (
          !k ||
          i.name.includes(k) ||
          (i.category || '').includes(k) ||
          i.unit.includes(k) ||
          i.spec.includes(k) ||
          i.supplier.includes(k)
        )
      })
      .slice()
      .sort((a, b) => (a.date === b.date ? b.updatedAt - a.updatedAt : b.date.localeCompare(a.date)))
  }, [items, kw, cat])

  const openNew = (): void => {
    setError('')
    setDraft(blankDraft())
  }

  const openEdit = (q: QuoteRecord): void => {
    setError('')
    setDraft({
      id: q.id,
      name: q.name,
      category: q.category || guessQuoteCategory(q.name),
      unit: q.unit,
      spec: q.spec,
      supplier: q.supplier,
      price: String(q.price),
      date: q.date,
      freight: q.freight,
      note: q.note
    })
  }

  /** 保存前先把能想到的冲突挑出来问一句 */
  const submit = async (): Promise<void> => {
    if (!draft) return
    const name = draft.name.trim()
    const supplier = draft.supplier.trim()
    const price = Number(draft.price)

    if (!name) return setError('品名不能空着')
    if (!supplier) return setError('供货商不能空着')
    if (!draft.unit.trim()) return setError('单位得填，单价是按哪个单位算的：斤 / 件 / 袋…')
    if (!Number.isFinite(price) || price <= 0) return setError('单价得是个大于 0 的数')

    const unit = draft.unit.trim()
    const spec = draft.spec.trim()

    // 同一家同一天同一个品名已经报过一次价，多半是重复点
    const dup = items.find(
      (q) =>
        q.id !== draft.id &&
        q.name === name &&
        q.unit === unit &&
        q.spec === spec &&
        q.supplier === supplier &&
        q.date === draft.date
    )
    if (dup) {
      const ok = window.confirm(
        `「${supplier}」在 ${draft.date} 已经报过 ${name} ${money(dup.price)} 元。\n\n还是要再记一笔 ${money(price)} 元吗？（记两笔会当成两次报价，比价时只认最后一条）`
      )
      if (!ok) return
    }

    // 跟这家上一次比，跳得太狠多半是输错了
    const prevSame = items
      .filter(
        (q) =>
          q.id !== draft.id &&
          q.name === name &&
          q.supplier === supplier &&
          q.date < draft.date
      )
      .sort((a, b) => b.date.localeCompare(a.date))[0]
    if (prevSame) {
      const ratio = price / prevSame.price
      if (ratio > 1.5 || ratio < 0.67) {
        const ok = window.confirm(
          `上次 ${prevSame.date} 记的是 ${money(prevSame.price)} 元，这次 ${money(price)} 元，差得有点多。\n\n确认没写错？`
        )
        if (!ok) return
      }
    }

    setBusy(true)
    try {
      const next = await window.quoteApi.save({
        id: draft.id,
        name,
        category: draft.category || guessQuoteCategory(name),
        unit,
        spec,
        supplier,
        price,
        date: draft.date,
        freight: draft.freight,
        note: draft.note
      })
      setItems(next.items)
      setDraft(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (q: QuoteRecord): Promise<void> => {
    if (!window.confirm(`删掉「${q.date} ${q.supplier} ${q.name} ${money(q.price)}」这条报价？`)) return
    const next = await window.quoteApi.remove(q.id)
    setItems(next.items)
  }

  return (
    <div className="qt-page">
      <div className="ent-head">
        <div>
          <h2>食材报价表</h2>
          <p className="ent-sub">
            记清谁家、哪天、什么价。同品名同规格每次报价都留一条，才比得出涨跌。
          </p>
        </div>
        <div className="ent-actions">
          <select
            className="qt-cat-filter"
            value={cat}
            onChange={(e) => setCat(e.target.value)}
            title="按食材品类筛"
          >
            <option value="">全部品类</option>
            {QUOTE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
            <option value="__none">未分类</option>
          </select>
          <input
            className="qt-search"
            placeholder="搜品名、规格或供货商"
            value={kw}
            onChange={(e) => setKw(e.target.value)}
          />
          <button className="btn btn-primary" onClick={openNew}>
            ＋ 记一笔报价
          </button>
        </div>
      </div>

      <div className="pur-stats">
        <div className="pur-stat">
          <span>品名</span>
          <strong>{stats.names}</strong>
          <em>个</em>
        </div>
        <div className="pur-stat">
          <span>报价供货商</span>
          <strong>{stats.suppliers}</strong>
          <em>家</em>
        </div>
        <div className="pur-stat">
          <span>本月报价</span>
          <strong>{stats.monthCount}</strong>
          <em>条</em>
        </div>
        <div className="pur-stat">
          <span>能比出价差</span>
          <strong>{stats.diffGroups}</strong>
          <em>个品名有高低价</em>
        </div>
        <div className={`pur-stat${stats.uncat > 0 ? ' pur-stat-warn' : ''}`}>
          <span>未分类</span>
          <strong>{stats.uncat}</strong>
          <em>个品名</em>
        </div>
      </div>

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>比价</h3>
          <span className="sl-sec-hint">
            同一品名同一规格，每家只算最新一条，按便宜到贵排。点供货商名字＝以后固定从他家买，再点一次取消
          </span>
        </div>
        <div className="ent-table-wrap qt-wrap">
          <table className="ent-table qt-table">
            <colgroup>
              <col style={{ width: 130 }} />
              <col style={{ width: 84 }} />
              <col style={{ width: 58 }} />
              <col style={{ width: 88 }} />
              <col style={{ width: 250 }} />
              <col style={{ width: 78 }} />
              <col style={{ width: 78 }} />
              <col style={{ width: 78 }} />
              <col />
            </colgroup>
            <thead>
              <tr>
                <th>品名</th>
                <th>品类</th>
                <th>单位</th>
                <th>规格</th>
                <th>各家报价（从低到高）</th>
                <th>最低</th>
                <th>最高</th>
                <th>价差</th>
                <th>最近报价</th>
              </tr>
            </thead>
            <tbody>
              {shownGroups.length === 0 && (
                <tr>
                  <td colSpan={9} className="pur-empty">
                    没搜到。换个词，或者点右上角「＋ 记一笔报价」。
                  </td>
                </tr>
              )}
              {shownGroups.map((g) => (
                <tr key={g.key}>
                  <td className="pur-name">{g.name}</td>
                  <td>
                    <CatTag cat={g.category} />
                  </td>
                  <td>{g.unit || '—'}</td>
                  <td>{g.spec || '—'}</td>
                  <td>
                    <div className="qt-tags">
                      {g.latest.map((x) => {
                        const isPin = pinned[`${g.name}|${g.unit}`] === x.supplier
                        return (
                          <span
                            key={x.id}
                            className={`qt-tag${x.price === g.min && g.max > g.min ? ' qt-tag-low' : ''}${
                              isPin ? ' qt-tag-pin' : ''
                            }`}
                            title={`${x.date} 报价${x.freight ? '（含运费）' : '（不含运费）'}\n点击＝以后固定从 ${x.supplier} 买`}
                            onClick={() => void togglePin(g.name, g.unit, x.supplier)}
                          >
                            {isPin && <i className="qt-pin-mark">✓</i>}
                            {x.supplier} {money(x.price)}
                            {x.delta !== null && x.delta !== 0 && (
                              <b className={x.delta > 0 ? 'qt-up' : 'qt-down'}>
                                {x.delta > 0 ? '↑' : '↓'}
                                {money(Math.abs(x.delta))}
                              </b>
                            )}
                          </span>
                        )
                      })}
                    </div>
                  </td>
                  <td className="pur-num">{money(g.min)}</td>
                  <td className="pur-num">{g.max > g.min ? money(g.max) : '—'}</td>
                  <td className={`pur-num${g.max > g.min ? ' pur-owe' : ''}`}>
                    {g.max > g.min ? money(Number((g.max - g.min).toFixed(2))) : '—'}
                  </td>
                  <td className="pur-note">{g.lastDate}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>报价明细</h3>
          <span className="sl-sec-hint">每条都留着，行内能改、能删</span>
        </div>
        <div className="ent-table-wrap qt-wrap qt-wrap-detail">
          <table className="ent-table qt-table">
            <colgroup>
              <col style={{ width: 92 }} />
              <col style={{ width: 120 }} />
              <col style={{ width: 84 }} />
              <col style={{ width: 58 }} />
              <col style={{ width: 88 }} />
              <col style={{ width: 92 }} />
              <col style={{ width: 78 }} />
              <col style={{ width: 62 }} />
              <col />
              <col style={{ width: 110 }} />
            </colgroup>
            <thead>
              <tr>
                <th>报价日</th>
                <th>品名</th>
                <th>品类</th>
                <th>单位</th>
                <th>规格</th>
                <th>供货商</th>
                <th>单价</th>
                <th>运费</th>
                <th>备注</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {detail.length === 0 && (
                <tr>
                  <td colSpan={10} className="pur-empty">
                    还没有报价记录。
                  </td>
                </tr>
              )}
              {detail.map((q) => (
                <tr key={q.id}>
                  <td>{q.date}</td>
                  <td className="pur-name">{q.name}</td>
                  <td>
                    <CatTag cat={q.category || guessQuoteCategory(q.name)} />
                  </td>
                  <td>{q.unit || '—'}</td>
                  <td>{q.spec || '—'}</td>
                  <td>{q.supplier}</td>
                  <td className="pur-num">{money(q.price)}</td>
                  <td>{q.freight ? '含' : <span className="pur-owe">不含</span>}</td>
                  <td className="pur-note">{q.note || '—'}</td>
                  <td>
                    <div className="pur-ops">
                      <button className="btn btn-ghost" onClick={() => openEdit(q)}>
                        改
                      </button>
                      <button className="btn btn-ghost" onClick={() => void remove(q)}>
                        删
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {draft && (
        <div className="ent-mask" onClick={() => !busy && setDraft(null)}>
          <div className="ent-dialog" onClick={(e) => e.stopPropagation()}>
            <h3>{draft.id ? '改这笔报价' : '记一笔报价'}</h3>
            <div className="qt-form">
              <label className="qt-field">
                <span>品名</span>
                <input
                  value={draft.name}
                  onChange={(e) => {
                    const v = e.target.value
                    // 品类没手动改过就跟着品名自动猜，改过就尊重手选的
                    const oldGuess = guessQuoteCategory(draft.name)
                    const auto = !draft.category || draft.category === oldGuess
                    setDraft({
                      ...draft,
                      name: v,
                      category: auto ? guessQuoteCategory(v) : draft.category
                    })
                  }}
                  placeholder="五花肉"
                />
              </label>
              <label className="qt-field">
                <span>品类</span>
                <select
                  value={draft.category}
                  onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                >
                  <option value="">未分类</option>
                  {QUOTE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label className="qt-field">
                <span>单位</span>
                <input
                  list="qt-unit-list"
                  value={draft.unit}
                  onChange={(e) => setDraft({ ...draft, unit: e.target.value })}
                  placeholder="斤"
                />
              </label>
              <datalist id="qt-unit-list">
                <option value="斤" />
                <option value="公斤" />
                <option value="件" />
                <option value="箱" />
                <option value="袋" />
                <option value="桶" />
                <option value="瓶" />
                <option value="盒" />
                <option value="把" />
              </datalist>
              <label className="qt-field">
                <span>规格</span>
                <input
                  value={draft.spec}
                  onChange={(e) => setDraft({ ...draft, spec: e.target.value })}
                  placeholder="包装说明，可不填：20L / 25kg"
                />
              </label>
              <label className="qt-field">
                <span>供货商</span>
                <input
                  value={draft.supplier}
                  onChange={(e) => setDraft({ ...draft, supplier: e.target.value })}
                  placeholder="李强"
                />
              </label>
              <label className="qt-field">
                <span>单价</span>
                <input
                  type="number"
                  step="0.01"
                  value={draft.price}
                  onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                  placeholder="13.50"
                />
              </label>
              <label className="qt-field">
                <span>报价日</span>
                <input
                  type="date"
                  value={draft.date}
                  onChange={(e) => setDraft({ ...draft, date: e.target.value })}
                />
              </label>
              <label className="qt-field qt-field-check">
                <input
                  type="checkbox"
                  checked={draft.freight}
                  onChange={(e) => setDraft({ ...draft, freight: e.target.checked })}
                />
                <span>这个价含运费（不勾＝不含）</span>
              </label>
              <label className="qt-field qt-field-wide">
                <span>备注</span>
                <input
                  value={draft.note}
                  onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                  placeholder="选填，比如：这批肥一点"
                />
              </label>
            </div>
            {error && <div className="qt-err">{error}</div>}
            <div className="qt-card-ops">
              <button className="btn btn-ghost" onClick={() => setDraft(null)} disabled={busy}>
                取消
              </button>
              <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
                {busy ? '存…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="ent-sync">
        <div className="ent-sync-title">从比价明细导入（可选）</div>
        <LedgerPanel focus="quotes" />
      </div>
    </div>
  )
}