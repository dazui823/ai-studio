import { Fragment, useEffect, useMemo, useState } from 'react'
import type { DishItem } from '../../main/services/dish.service'
import type { QuoteRecord } from '../../main/services/quote.service'
import type { DishCost, MarginLevel } from '../../main/services/dish.calc'
import {
  CATEGORY_RULES,
  DISH_CATEGORIES,
  calcDish,
  latestPriceMap,
  marginLevel,
  priceKey,
  ruleOf
} from '../../main/services/dish.calc'

function money(n: number): string {
  return n.toFixed(2)
}

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`
}

function levelClass(level: MarginLevel): string {
  return `ds-rate ds-rate-${level}`
}

/** 换分类时，只有还停在旧默认值上的金额才跟着换，手改过的保留 */
function bump(val: string, oldDef: number, newDef: number): string {
  const n = Number(val)
  if (val === '' || !Number.isFinite(n) || Math.abs(n - oldDef) < 0.005) return String(newDef)
  return val
}

interface DraftLine {
  /** 下拉里选中的 "品名|单位" */
  key: string
  qty: string
}

interface Draft {
  id?: string
  name: string
  category: string
  price: string
  aux: string
  seasoning: string
  fuel: string
  lines: DraftLine[]
}

function blankDraft(): Draft {
  const rule = ruleOf('热菜')
  return {
    name: '',
    category: '热菜',
    price: '',
    aux: String(rule.aux),
    seasoning: String(rule.seasoning),
    fuel: String(rule.fuel),
    lines: [{ key: '', qty: '' }]
  }
}

export default function RecipeBook() {
  const [dishes, setDishes] = useState<DishItem[]>([])
  const [quotes, setQuotes] = useState<QuoteRecord[]>([])
  const [pinned, setPinned] = useState<Record<string, string>>({})
  const [kw, setKw] = useState('')
  const [openId, setOpenId] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [impBusy, setImpBusy] = useState(false)
  const [impMsg, setImpMsg] = useState('')
  const [impErr, setImpErr] = useState('')

  useEffect(() => {
    void window.dishApi.get().then((d) => setDishes(d.items))
    void window.quoteApi.get().then((d) => {
      setQuotes(d.items)
      setPinned(d.pinned ?? {})
    })
  }, [])

  /** 从 Excel 导菜品：只认「菜名」，写库只碰 dish.json */
  const doImport = async (): Promise<void> => {
    setImpErr('')
    setImpMsg('')
    setImpBusy(true)
    try {
      const pv = await window.dishImportApi.preview()
      if (pv.canceled) return
      if (!pv.ok) {
        setImpErr(pv.error || '这张表读不出来')
        return
      }
      const tip = `认出的表是「${pv.sheet ?? '—'}」：${pv.total} 道菜${
        pv.lines ? `、${pv.lines} 条用料` : ''
      }。\n同名菜按新表覆盖，新菜直接新增。写进去？`
      if (!window.confirm(tip)) return
      const r = await window.dishImportApi.run(pv.file as string)
      if (!r.ok) {
        setImpErr(r.error || '导入没成功')
        return
      }
      setImpMsg(
        `导进 ${r.total} 道菜${r.lines ? `、${r.lines} 条用料` : ''}，库里同名的已经按新表更新。`
      )
      const d = await window.dishApi.get()
      setDishes(d.items)
    } catch (e) {
      setImpErr(e instanceof Error ? e.message : String(e))
    } finally {
      setImpBusy(false)
    }
  }

  const priceMap = useMemo(() => latestPriceMap(quotes, pinned), [quotes, pinned])

  const options = useMemo(() => {
    const seen = new Map<string, { key: string; label: string }>()
    for (const q of quotes) {
      const k = priceKey(q.name, q.unit)
      if (seen.has(k)) continue
      const hit = priceMap.get(k)
      seen.set(k, {
        key: k,
        label: `${q.name}（${q.unit || '—'}）· ${money(hit ? hit.price : q.price)}${
          hit ? ` · ${hit.supplier} ${hit.date.slice(5)}` : ''
        }`
      })
    }
    return [...seen.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh'))
  }, [quotes, priceMap])

  const costs = useMemo(() => {
    const m = new Map<string, DishCost>()
    for (const d of dishes) m.set(d.id, calcDish(d, priceMap))
    return m
  }, [dishes, priceMap])

  const shown = useMemo(() => {
    const k = kw.trim()
    const list = k ? dishes.filter((d) => d.name.includes(k) || d.category.includes(k)) : dishes
    return list.slice().sort((a, b) => {
      // 六类成本分类按固定顺序在前；收银机带来的其他分类（白酒专区、餐盒…）排在后面，自己聚成一堆
      const rank = (c: string): number => {
        const i = DISH_CATEGORIES.indexOf(c as never)
        return i < 0 ? DISH_CATEGORIES.length : i
      }
      const byCat = rank(a.category) - rank(b.category)
      if (byCat !== 0) return byCat
      const byCatName = a.category.localeCompare(b.category, 'zh')
      if (byCatName !== 0) return byCatName
      return a.name.localeCompare(b.name, 'zh')
    })
  }, [dishes, kw])

  const stats = useMemo(() => {
    let ok = 0
    let bad = 0
    let missing = 0
    let rateSum = 0
    let rateCount = 0
    let sellable = 0
    for (const d of dishes) {
      const c = costs.get(d.id)
      if (!c) continue
      // 售价 0 的是免费送的（切点洋葱、咸菜这类小料），毛利恒为负，不进达标统计
      if (!(d.price > 0)) continue
      sellable += 1
      if (c.missingCount === 0 && d.price > 0) rateSum += c.grossRate
      if (c.missingCount === 0 && d.price > 0) rateCount += 1
      if (c.missingCount > 0) {
        missing += c.missingCount
        continue
      }
      if (c.ok) ok += 1
      else bad += 1
    }
    return {
      count: dishes.length,
      sellable,
      ok,
      bad,
      missing,
      avgRate: rateCount > 0 ? rateSum / rateCount : 0
    }
  }, [dishes, costs])

  const openNew = (): void => {
    setError('')
    setDraft(blankDraft())
  }

  const openEdit = (d: DishItem): void => {
    setError('')
    setDraft({
      id: d.id,
      name: d.name,
      category: d.category,
      price: String(d.price),
      aux: String(d.auxCost),
      seasoning: String(d.seasoningCost),
      fuel: String(d.fuelCost),
      lines: d.lines.length ? d.lines.map((l) => ({ key: priceKey(l.product, l.unit), qty: String(l.qty) })) : [{ key: '', qty: '' }]
    })
  }

  const changeCategory = (next: string): void => {
    setDraft((prev) => {
      if (!prev) return prev
      const oldRule = ruleOf(prev.category)
      const newRule = ruleOf(next)
      return {
        ...prev,
        category: next,
        aux: bump(prev.aux, oldRule.aux, newRule.aux),
        seasoning: bump(prev.seasoning, oldRule.seasoning, newRule.seasoning),
        fuel: bump(prev.fuel, oldRule.fuel, newRule.fuel)
      }
    })
  }

  const setLine = (i: number, patch: Partial<DraftLine>): void => {
    setDraft((prev) => {
      if (!prev) return prev
      const lines = prev.lines.slice()
      lines[i] = { ...lines[i], ...patch }
      return { ...prev, lines }
    })
  }

  const addLine = (): void => {
    setDraft((prev) => (prev ? { ...prev, lines: [...prev.lines, { key: '', qty: '' }] } : prev))
  }

  const dropLine = (i: number): void => {
    setDraft((prev) => {
      if (!prev) return prev
      const lines = prev.lines.filter((_, idx) => idx !== i)
      return { ...prev, lines: lines.length ? lines : [{ key: '', qty: '' }] }
    })
  }

  /** 弹窗里实时算，改一个数马上看见成本怎么变 */
  const draftCost = useMemo<DishCost | null>(() => {
    if (!draft) return null
    const lines = draft.lines
      .filter((l) => l.key && Number(l.qty) > 0)
      .map((l) => {
        const [product, unit] = l.key.split('|')
        return { product, unit, qty: Number(l.qty) }
      })
    if (lines.length === 0) return null
    return calcDish(
      {
        price: Number(draft.price) || 0,
        category: draft.category,
        auxCost: Number(draft.aux) || 0,
        seasoningCost: Number(draft.seasoning) || 0,
        fuelCost: Number(draft.fuel) || 0,
        lines
      },
      priceMap
    )
  }, [draft, priceMap])

  const save = async (): Promise<void> => {
    if (!draft) return
    setError('')
    const name = draft.name.trim()
    if (!name) {
      setError('菜名得填')
      return
    }
    const price = Number(draft.price)
    if (!Number.isFinite(price) || price < 0) {
      setError('售价填个正数')
      return
    }
    const lines = draft.lines
      .filter((l) => l.key && Number(l.qty) > 0)
      .map((l) => {
        const [product, unit] = l.key.split('|')
        return { product, unit, qty: Number(l.qty) }
      })
    if (lines.length === 0) {
      setError('至少填一样主料和用量，不然成本算不出来')
      return
    }

    setBusy(true)
    try {
      const next = await window.dishApi.save({
        id: draft.id,
        name,
        category: draft.category,
        price,
        auxCost: Number(draft.aux) || 0,
        seasoningCost: Number(draft.seasoning) || 0,
        fuelCost: Number(draft.fuel) || 0,
        lines
      })
      setDishes(next.items)
      setDraft(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (d: DishItem): Promise<void> => {
    if (!window.confirm(`删掉「${d.name}」这道菜？`)) return
    const next = await window.dishApi.remove(d.id)
    setDishes(next.items)
    if (openId === d.id) setOpenId('')
  }

  const cellMoney = (n: number): string => money(n)

  return (
    <div className="ds-page">
      <div className="ent-head">
        <div>
          <h2>菜单 / 菜品库</h2>
          <p className="ent-sub">
            成本四项：主料按净料用量算，辅料、调料、燃料按品类粗算。达标线也按品类走。
          </p>
        </div>
        <div className="ent-actions">
          <input
            className="qt-search"
            placeholder="搜菜名或分类"
            value={kw}
            onChange={(e) => setKw(e.target.value)}
          />
          <button className="btn btn-primary" onClick={openNew}>
            ＋ 记一道菜
          </button>
        </div>
      </div>

      <div className="pur-stats">
        <div className="pur-stat">
          <span>菜品</span>
          <strong>{stats.count}</strong>
          <em>道</em>
        </div>
        <div className="pur-stat">
          <span>达标</span>
          <strong>
            {stats.ok}
            <i className="ds-of">/{stats.sellable}</i>
          </strong>
          <em>按品类目标毛利</em>
        </div>
        <div className={`pur-stat${stats.bad > 0 ? ' ds-stat-warn' : ''}`}>
          <span>毛利率不达标</span>
          <strong>{stats.bad}</strong>
          <em>道，低于本品类目标线</em>
        </div>
        <div className={`pur-stat${stats.missing > 0 ? ' ds-stat-warn' : ''}`}>
          <span>缺行情</span>
          <strong>{stats.missing}</strong>
          <em>项主料没报价</em>
        </div>
      </div>

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>菜品清单</h3>
          <span className="sl-sec-hint">主料按报价算，辅料／调料／燃料是品类粗算，点「明细」看每样怎么来的</span>
        </div>
        <div className="ent-table-wrap qt-wrap">
          <table className="ent-table qt-table ds-table">
            <colgroup>
              <col style={{ width: 66 }} />
              <col style={{ width: 126 }} />
              <col style={{ width: 68 }} />
              <col />
              <col style={{ width: 60 }} />
              <col style={{ width: 60 }} />
              <col style={{ width: 60 }} />
              <col style={{ width: 68 }} />
              <col style={{ width: 68 }} />
              <col style={{ width: 86 }} />
              <col style={{ width: 134 }} />
            </colgroup>
            <thead>
              <tr>
                <th>分类</th>
                <th>菜名</th>
                <th>售价</th>
                <th>主料</th>
                <th>辅料</th>
                <th>调料</th>
                <th>燃料</th>
                <th>成本</th>
                <th>毛利</th>
                <th>毛利率</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr>
                  <td colSpan={11} className="pur-empty">
                    还没有菜。点右上角「＋ 记一道菜」，或者换个词搜。
                  </td>
                </tr>
              )}
              {shown.map((d) => {
                const c = costs.get(d.id)
                const level = c ? marginLevel(c.grossRate, c.targetRate) : 'ok'
                const open = openId === d.id
                return (
                  <Fragment key={d.id}>
                    <tr>
                      <td>
                        <span className="ds-cat" data-cat={d.category}>{d.category}</span>
                      </td>
                      <td className="pur-name">{d.name}</td>
                      <td className="pur-num">{money(d.price)}</td>
                      <td className="ds-cell">
                        <div className="ds-mini">
                          {c && c.lines.length > 0 ? (
                            c.lines.map((l, i) => (
                              <button
                                key={i}
                                className={`ds-mini-item${l.missing ? ' ds-mini-miss' : ''}`}
                                title={`${l.qty} ${l.unit} × ${l.unitPrice ?? '?'} = ${money(l.amount)}${
                                  l.supplier ? `（${l.supplier} ${l.date}）` : '（报价表里没有）'
                                }`}
                                onClick={() => setOpenId(open ? '' : d.id)}
                              >
                                {l.product} {l.qty}
                                {l.unit}
                              </button>
                            ))
                          ) : (
                            <span className="ds-none">—</span>
                          )}
                        </div>
                      </td>
                      <td className="pur-num">{c ? cellMoney(c.auxCost) : '—'}</td>
                      <td className="pur-num">{c ? cellMoney(c.seasoningCost) : '—'}</td>
                      <td className="pur-num">{c ? cellMoney(c.fuelCost) : '—'}</td>
                      <td className="pur-num">{c ? money(c.cost) : '—'}</td>
                      <td className={`pur-num${c && c.gross < 0 ? ' pur-owe' : ''}`}>
                        {c ? money(c.gross) : '—'}
                      </td>
                      <td>
                        {c && c.missingCount > 0 ? (
                          <span className="ds-rate ds-rate-thin" title="有主料没行情，成本算少了，毛利率不准">
                            算不准
                          </span>
                        ) : !(d.price > 0) ? (
                          <span className="ds-rate" style={{ color: 'var(--text-muted)' }} title="没有售价（免费送的小料或赠品），算不了毛利率">
                            —
                          </span>
                        ) : (
                          <span className={levelClass(level)} title={`目标 ${c ? pct(c.targetRate) : ''}`}>
                            {c ? pct(c.grossRate) : '—'}
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="qt-card-ops">
                          <button className="btn btn-ghost btn-xs" onClick={() => setOpenId(open ? '' : d.id)}>
                            {open ? '收起' : '明细'}
                          </button>
                          <button className="btn btn-ghost btn-xs" onClick={() => openEdit(d)}>
                            改
                          </button>
                          <button className="btn btn-ghost btn-xs" onClick={() => void remove(d)}>
                            删
                          </button>
                        </div>
                      </td>
                    </tr>
                    {open && c && (
                      <tr className="ds-detail-row">
                        <td colSpan={11}>
                          <div className="ds-detail">
                            <div className="ds-detail-grp">
                              <em className="ds-detail-kind">主料</em>
                              {c.lines.length === 0 && <span className="ds-none">没填</span>}
                              {c.lines.map((l, i) => (
                                <span key={i} className={`ds-chip${l.missing ? ' ds-chip-miss' : ''}`}>
                                  {l.product} {l.qty} {l.unit}
                                  {l.unitPrice !== null ? (
                                    <>
                                      {' '}
                                      × {money(l.unitPrice)} = <b>{money(l.amount)}</b>
                                      <i>
                                        {l.supplier} {l.date.slice(5)}
                                      </i>
                                    </>
                                  ) : (
                                    <i>报价表里没有</i>
                                  )}
                                </span>
                              ))}
                            </div>
                            <div className="ds-detail-grp">
                              <em className="ds-detail-kind">辅料</em>
                              <span className="ds-chip">
                                粗算 <b>{money(c.auxCost)}</b>
                              </span>
                            </div>
                            <div className="ds-detail-grp">
                              <em className="ds-detail-kind">调料</em>
                              <span className="ds-chip">
                                粗算 <b>{money(c.seasoningCost)}</b>
                              </span>
                            </div>
                            <div className="ds-detail-grp">
                              <em className="ds-detail-kind">燃料</em>
                              <span className="ds-chip">
                                粗算 <b>{money(c.fuelCost)}</b>
                              </span>
                            </div>
                            <div className="ds-detail-grp">
                              <em className="ds-detail-kind">合计</em>
                              <span className="ds-chip ds-chip-sum">
                                主 {money(c.materialCost)} ＋ 辅 {money(c.auxCost)} ＋ 调{' '}
                                {money(c.seasoningCost)} ＋ 燃 {money(c.fuelCost)} ＝{' '}
                                <b>{money(c.cost)}</b>
                              </span>
                              <span className="ds-chip">
                                售价 {money(d.price)} → 毛利 <b>{money(c.gross)}</b>（目标{' '}
                                {pct(c.targetRate)}）
                              </span>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      {draft && (
        <div className="ds-mask" onClick={() => !busy && setDraft(null)}>
          <div className="ds-modal" onClick={(e) => e.stopPropagation()}>
            <div className="ds-modal-h">
              <h3>{draft.id ? '改这道菜' : '记一道菜'}</h3>
              <button className="ds-x" onClick={() => !busy && setDraft(null)}>
                ×
              </button>
            </div>

            <div className="ds-modal-b">
              <div className="ds-row">
                <label className="ds-field ds-field-wide">
                  <span>菜名</span>
                  <input
                    value={draft.name}
                    placeholder="红烧排骨"
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </label>
                <label className="ds-field">
                  <span>分类</span>
                  <select value={draft.category} onChange={(e) => changeCategory(e.target.value)}>
                    {DISH_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ds-field">
                  <span>售价（元）</span>
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={draft.price}
                    placeholder="58"
                    onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                  />
                </label>
              </div>

              <div className="ds-lines">
                <div className="ds-lines-h">
                  <span>主料</span>
                  <span className="ds-lines-hint">
                    单价自动取报价表最近一次，用量按报价单位填（0.8 = 八两，0.006 袋 = 3 两）
                  </span>
                </div>
                {draft.lines.map((l, i) => (
                  <div className="ds-line" key={i}>
                    <select
                      className="ds-line-sel"
                      value={l.key}
                      onChange={(e) => setLine(i, { key: e.target.value })}
                    >
                      <option value="">选主料…</option>
                      {options.map((o) => (
                        <option key={o.key} value={o.key}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    <input
                      className="ds-line-qty"
                      type="number"
                      min={0}
                      step={0.01}
                      placeholder="用量"
                      value={l.qty}
                      onChange={(e) => setLine(i, { qty: e.target.value })}
                    />
                    <span className="ds-line-unit">{l.key ? l.key.split('|')[1] || '—' : '单位'}</span>
                    <button className="btn btn-ghost btn-xs" onClick={() => dropLine(i)}>
                      删
                    </button>
                  </div>
                ))}
                <button className="btn btn-ghost btn-xs ds-add" onClick={addLine}>
                  ＋ 再加一样主料
                </button>
                {options.length === 0 && (
                  <p className="ds-warn">报价表还是空的，先去「食材报价表」记几条，这里才选得出料。</p>
                )}
              </div>

              <div className="ds-row">
                <label className="ds-field">
                  <span>辅料（元）</span>
                  <input
                    type="number"
                    min={0}
                    step={0.1}
                    value={draft.aux}
                    onChange={(e) => setDraft({ ...draft, aux: e.target.value })}
                  />
                  <em className="ds-field-hint">该类默认 {ruleOf(draft.category).aux}</em>
                </label>
                <label className="ds-field">
                  <span>调料（元）</span>
                  <input
                    type="number"
                    min={0}
                    step={0.1}
                    value={draft.seasoning}
                    onChange={(e) => setDraft({ ...draft, seasoning: e.target.value })}
                  />
                  <em className="ds-field-hint">该类默认 {ruleOf(draft.category).seasoning}</em>
                </label>
                <label className="ds-field">
                  <span>燃料（元）</span>
                  <input
                    type="number"
                    min={0}
                    step={0.1}
                    value={draft.fuel}
                    onChange={(e) => setDraft({ ...draft, fuel: e.target.value })}
                  />
                  <em className="ds-field-hint">该类默认 {ruleOf(draft.category).fuel}</em>
                </label>
              </div>

              {draftCost && (
                <div className="ds-preview">
                  <span>主 {money(draftCost.materialCost)}</span>
                  <span>辅 {money(draftCost.auxCost)}</span>
                  <span>调 {money(draftCost.seasoningCost)}</span>
                  <span>燃 {money(draftCost.fuelCost)}</span>
                  <span>
                    成本 <b>{money(draftCost.cost)}</b>
                  </span>
                  <span>
                    毛利 <b>{money(draftCost.gross)}</b>
                  </span>
                  <span className={levelClass(marginLevel(draftCost.grossRate, draftCost.targetRate))}>
                    {pct(draftCost.grossRate)} / 目标 {pct(draftCost.targetRate)}
                  </span>
                  {draftCost.missingCount > 0 && (
                    <span className="ds-warn">有 {draftCost.missingCount} 样没行情，成本算少了</span>
                  )}
                </div>
              )}

              {error && <p className="qt-err">{error}</p>}
            </div>

            <div className="ds-modal-f">
              <button className="btn" onClick={() => setDraft(null)} disabled={busy}>
                取消
              </button>
              <button className="btn btn-primary" onClick={() => void save()} disabled={busy}>
                {busy ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="ent-sync">
        <div className="ent-sync-title">从表导入菜品（可选）</div>
        <div className="ent-open">
          <div className="ent-open-head">
            <strong>菜品表</strong>
            <span>
              第一行要有「菜名」，售价有就导；分类、辅料、调料、燃料、用料这些列可以先空着，以后补。
            </span>
          </div>
          <div className="ent-open-acts">
            <button className="btn" onClick={() => void doImport()} disabled={impBusy}>
              {impBusy ? '导…' : '← 选文件导入'}
            </button>
          </div>
        </div>
        {impMsg && <div className="ent-open-msg">{impMsg}</div>}
        {impErr && <div className="qt-err">{impErr}</div>}
      </div>
    </div>
  )
}