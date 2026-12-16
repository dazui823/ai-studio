import { useEffect, useMemo, useState } from 'react'
import type { StockViewPayload } from '../../main/services/stock.service'
import type { QuoteRecord } from '../../main/services/quote.service'
import { countAmount } from '../../main/services/stock.calc'
import { latestPriceMap, priceKey } from '../../main/services/dish.calc'

function money(n: number): string {
  return n.toFixed(2)
}

function dayText(d: string): string {
  return d ? d.slice(5) : '—'
}

function agoText(days: number): string {
  if (days < 0) return '没盘过'
  if (days === 0) return '今天'
  return `${days} 天前`
}

/** 安全线那一格：改完失焦才落盘，别每敲一个字就写一次文件 */
function SafetyCell({
  product,
  unit,
  value,
  onSave
}: {
  product: string
  unit: string
  value: number
  onSave: (product: string, unit: string, qty: number) => void
}) {
  const [text, setText] = useState(value > 0 ? String(value) : '')

  useEffect(() => {
    setText(value > 0 ? String(value) : '')
  }, [value])

  const commit = (raw: string): void => {
    const n = Number(raw)
    const next = Number.isFinite(n) && n > 0 ? n : 0
    if (next === value) return
    onSave(product, unit, next)
  }

  return (
    <input
      className="iv-safety"
      type="number"
      min={0}
      step={1}
      placeholder="不管"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
      }}
    />
  )
}

export default function StockPanel() {
  const [data, setData] = useState<StockViewPayload | null>(null)
  const [quotes, setQuotes] = useState<QuoteRecord[]>([])
  const [pinned, setPinned] = useState<Record<string, string>>({})
  const [kw, setKw] = useState('')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draftDate, setDraftDate] = useState('')
  const [draftNote, setDraftNote] = useState('')
  const [qtyMap, setQtyMap] = useState<Record<string, string>>({})
  const [pickKw, setPickKw] = useState('')
  /** 只列还没填数量的品项，盘完一屏后扫一眼有没有漏 */
  const [onlyEmpty, setOnlyEmpty] = useState(false)

  useEffect(() => {
    void window.stockApi.view().then((d) => {
      setData(d)
      setDraftDate(d.today)
    })
    void window.quoteApi.get().then((d) => {
      setQuotes(d.items)
      setPinned(d.pinned ?? {})
    })
  }, [])

  const priceMap = useMemo(() => latestPriceMap(quotes, pinned), [quotes, pinned])

  const rows = data?.view.rows ?? []

  const shown = useMemo(() => {
    const k = kw.trim()
    const list = k ? rows.filter((r) => r.product.includes(k)) : rows
    return list.slice().sort((a, b) => {
      // 缺货的、没行情的顶上，剩下的按金额从大到小——压钱多的先看见
      const wa = (a.low ? 2 : 0) + (a.missing ? 1 : 0)
      const wb = (b.low ? 2 : 0) + (b.missing ? 1 : 0)
      if (wa !== wb) return wb - wa
      return b.amount - a.amount
    })
  }, [rows, kw])

  const draftLines = useMemo(() => {
    const out: Array<{ product: string; unit: string; qty: number; price: number | null; amount: number }> = []
    for (const [key, raw] of Object.entries(qtyMap)) {
      // 空着 = 没盘；填 0 = 盘过了、一点不剩。两者意思不同，0 得留下来
      if (!String(raw).trim()) continue
      const qty = Number(raw)
      if (!Number.isFinite(qty) || qty < 0) continue
      const [product, unit] = key.split('|')
      const hit = priceMap.get(priceKey(product, unit))
      out.push({
        product,
        unit,
        qty,
        price: hit ? hit.price : null,
        amount: hit ? Math.round(hit.price * qty * 100) / 100 : 0
      })
    }
    return out.sort((a, b) => b.amount - a.amount)
  }, [qtyMap, priceMap])

  const draftTotal = useMemo(
    () => Math.round(draftLines.reduce((s, l) => s + l.amount, 0) * 100) / 100,
    [draftLines]
  )

  const pickList = useMemo(() => {
    const items = (data?.items ?? []).filter((it) => it.product)
    const k = pickKw.trim()
    const base = k ? items.filter((it) => it.product.includes(k)) : items
    if (!onlyEmpty) return base
    return base.filter((it) => !String(qtyMap[priceKey(it.product, it.unit)] ?? '').trim())
  }, [data, pickKw, onlyEmpty, qtyMap])

  // 盘点弹窗里「填了几样 / 一共几样」——58 个框滚到底，空着的根本看不出来
  const itemTotal = useMemo(() => (data?.items ?? []).filter((it) => it.product).length, [data])
  const emptyCount = Math.max(0, itemTotal - draftLines.length)

  const saveSafety = async (product: string, unit: string, qty: number): Promise<void> => {
    const next = await window.stockApi.safety(product, unit, qty)
    setData(next)
  }

  const openCount = (): void => {
    setError('')
    setDraftNote('')
    setQtyMap({})
    setPickKw('')
    setDraftDate(data?.today ?? '')
    setOpen(true)
  }

  const submit = async (): Promise<void> => {
    const lines = draftLines.map((l) => ({ product: l.product, unit: l.unit, qty: l.qty }))
    if (lines.length === 0) {
      setError('一样都没填数量，这条盘点没内容')
      return
    }
    // 一天只留一张，再存就是顶掉旧的——顶掉之前必须说一声，不然上午盘的十样会被下午的两样悄悄冲掉
    const exist = (data?.counts ?? []).find((c) => c.date === draftDate)
    if (exist) {
      const ok = window.confirm(
        `${draftDate} 已经盘过一次了（${exist.lines.length} 样）。\n再存会把它顶掉，换成这次填的 ${lines.length} 样。确定？`
      )
      if (!ok) return
    }
    setBusy(true)
    try {
      const next = await window.stockApi.save({ date: draftDate, lines, note: draftNote })
      setData(next)
      setOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const removeCount = async (id: string, date: string): Promise<void> => {
    if (!window.confirm(`删掉 ${date} 这张盘点单？倒挤消耗会跟着变。`)) return
    const next = await window.stockApi.remove(id)
    setData(next)
  }

  const removeStockIn = async (id: string, date: string, supplier: string): Promise<void> => {
    if (!window.confirm(`删掉 ${date}「${supplier}」这张入库单？账面数量会跟着减。`)) return
    const next = await window.stockApi.removeIn(id)
    setData(next)
  }

  if (!data) return <div className="qt-page">正在读库存…</div>

  const v = data.view
  const u = data.usage

  return (
    <div className="qt-page iv-page">
      <div className="ent-head">
        <div>
          <h2>库存报表</h2>
          <p className="ent-sub">
            账面数量 = 最近盘点 ＋ 盘点之后进的货。出库没记，所以账面只会偏多，靠下次盘点校正。
          </p>
        </div>
        <div className="ent-actions">
          <input
            className="qt-search"
            placeholder="搜品名"
            value={kw}
            onChange={(e) => setKw(e.target.value)}
          />
          <button className="btn btn-primary" onClick={openCount}>
            ＋ 盘一次
          </button>
        </div>
      </div>

      <div className="pur-stats">
        <div className="pur-stat">
          <span>库存总额</span>
          <strong>{money(v.totalAmount)}</strong>
          <em>按账面数量折价</em>
        </div>
        <div className="pur-stat">
          <span>品项</span>
          <strong>{v.rows.length}</strong>
          <em>
            {v.missingCount > 0 ? `${v.missingCount} 项没报价` : '都有进价'}
          </em>
        </div>
        <div className={`pur-stat${v.lowCount > 0 ? ' ds-stat-warn' : ''}`}>
          <span>低于安全线</span>
          <strong>{v.lowCount}</strong>
          <em>该补货了</em>
        </div>
        <div className={`pur-stat${v.staleCount > 0 ? ' iv-stat-warn' : ''}`}>
          <span>超 30 天没盘</span>
          <strong>{v.staleCount}</strong>
          <em>数可能不准了</em>
        </div>
      </div>

      {u ? (
        <div className="iv-usage">
          <div className="iv-usage-h">
            <b>上期消耗</b>
            <span>
              {u.fromDate} → {u.toDate}，共 {u.days} 天
            </span>
          </div>
          <div className="iv-usage-line">
            <span>
              期初 <b>{money(u.openingAmount)}</b>
            </span>
            <i>＋</i>
            <span>
              进货 <b>{money(u.purchaseAmount)}</b>
            </span>
            <i>−</i>
            <span>
              期末 <b>{money(u.closingAmount)}</b>
            </span>
            <i>＝</i>
            <span className="iv-usage-result">
              吃了 <b>{money(u.usage)}</b>
            </span>
          </div>
          <p className="iv-usage-note">
            期初期末都按当前进价折算，这期间进价涨了或者降了，这个数会跟着偏一点。
            {u.missingCount > 0 && ` 有 ${u.missingCount} 行没报价，没算进金额。`}
          </p>
          {u.bothCount < u.itemTotal ? (
            <p className="iv-usage-warn">
              <b>这个数是上限，真实消耗比 {money(u.usage)} 低。</b>
              两张盘点单都盘到的只有 {u.bothCount} 样，店里一共 {u.itemTotal} 个品项，
              剩下 {u.itemTotal - u.bothCount} 样没盘，它们的进货全按「已经吃光了」算。
              想算准就盘全：每样都填真实剩余量，确实一点不剩的才填 0。
            </p>
          ) : (
            <p className="iv-usage-ok">两次盘点单都盘全了，这个消耗就是准的。</p>
          )}

          {u.qtyLines.length > 0 && (
            <div className="iv-qty-usage">
              <div className="iv-qty-usage-h">
                <b>按品算的数量消耗</b>
                <span>入库单带品名，这个比金额倒挤准</span>
              </div>
              <div className="iv-qty-usage-list">
                {u.qtyLines.slice(0, 10).map((l) => (
                  <span key={`${l.product}|${l.unit}`} className="iv-qty-chip">
                    {l.product}
                    <b>{l.usageQty}</b>
                    {l.unit}
                  </span>
                ))}
                {u.qtyLines.length > 10 && (
                  <span className="iv-qty-more">还有 {u.qtyLines.length - 10} 样</span>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="iv-tip">
          再盘一次就有上期消耗了——两次盘点之间，系统按「期初 ＋ 进货 − 期末」倒挤你实际吃了多少。
        </div>
      )}

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>库存清单</h3>
          <span className="sl-sec-hint">
            账面数量 = 最近盘点 ＋ 盘点后入库，金额按报价表最近一次进价折算。安全线填了才提醒，空着不管。
          </span>
        </div>
        <div className="ent-table-wrap iv-table-wrap">
          <table className="ent-table iv-table">
            <colgroup>
              <col style={{ width: 170 }} />
              <col style={{ width: 50 }} />
              <col style={{ width: 84 }} />
              <col style={{ width: 84 }} />
              <col style={{ width: 88 }} />
              <col style={{ width: 76 }} />
              <col style={{ width: 92 }} />
              <col style={{ width: 76 }} />
              <col style={{ width: 84 }} />
              <col style={{ width: 76 }} />
            </colgroup>
            <thead>
              <tr>
                <th>品名</th>
                <th>单位</th>
                <th>账面数量</th>
                <th>最近盘点</th>
                <th>盘点后入库</th>
                <th>进价</th>
                <th>库存金额</th>
                <th>安全线</th>
                <th>上次盘于</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr>
                  <td colSpan={10} className="pur-empty">
                    {rows.length === 0
                      ? '品档是空的。先到「食材报价表」记几条进价，这里会自动生成品档。'
                      : '没搜到。'}
                  </td>
                </tr>
              )}
              {shown.map((r) => {
                const key = `${r.product}|${r.unit}`
                return (
                  <tr key={key} className={r.low ? 'iv-row-low' : undefined}>
                    <td className="pur-name">{r.product}</td>
                    <td>{r.unit || '—'}</td>
                    <td className="pur-num iv-book">
                      {r.bookQty > 0 ? r.bookQty : '—'}
                    </td>
                    <td className="pur-num">{r.countedQty > 0 ? r.countedQty : '—'}</td>
                    <td className="pur-num iv-in">
                      {r.inQty > 0 ? `+${r.inQty}` : '—'}
                    </td>
                    <td className="pur-num">{r.unitPrice !== null ? money(r.unitPrice) : '—'}</td>
                    <td className="pur-num">{r.missing ? '算不准' : money(r.amount)}</td>
                    <td>
                      <SafetyCell
                        product={r.product}
                        unit={r.unit}
                        value={r.safetyQty}
                        onSave={(p, un, q) => void saveSafety(p, un, q)}
                      />
                    </td>
                    <td className="iv-ago">{agoText(r.daysSince)}</td>
                    <td>
                      {r.missing ? (
                        <span className="iv-tag iv-tag-warn">没报价</span>
                      ) : r.low ? (
                        <span className="iv-tag iv-tag-bad">该补</span>
                      ) : r.daysSince < 0 ? (
                        <span className="iv-tag">没盘过</span>
                      ) : (
                        <span className="iv-tag iv-tag-ok">正常</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>入库流水</h3>
          <span className="sl-sec-hint">
            一张单据一条。账面数量 = 最近盘点 ＋ 盘点之后这些入库；出库没记，所以只会偏多。
          </span>
        </div>
        <div className="ent-table-wrap iv-wrap-auto">
          <table className="ent-table iv-table-plain">
            <colgroup>
              <col style={{ width: 104 }} />
              <col style={{ width: 200 }} />
              <col style={{ width: 68 }} />
              <col style={{ width: 92 }} />
              <col style={{ width: 76 }} />
              <col />
              <col style={{ width: 72 }} />
            </colgroup>
            <thead>
              <tr>
                <th>入库日</th>
                <th>供货商</th>
                <th>品项</th>
                <th>合计金额</th>
                <th>来源</th>
                <th>备注</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {data.stockIns.length === 0 && (
                <tr>
                  <td colSpan={7} className="pur-empty">
                    还没有入库单。等「单据识别」做好，拍一张进货单就直接落这儿；着急也可以手动补。
                  </td>
                </tr>
              )}
              {data.stockIns.map((r) => (
                <tr key={r.id}>
                  <td>{r.date}</td>
                  <td className="pur-name">{r.supplier}</td>
                  <td className="pur-num">{r.lines.length}</td>
                  <td className="pur-num">{money(r.amount)}</td>
                  <td>
                    <span className={`iv-tag${r.source === '单据' ? ' iv-tag-ok' : ''}`}>
                      {r.source}
                    </span>
                  </td>
                  <td className="iv-note">{r.note || '—'}</td>
                  <td>
                    <button
                      className="btn btn-ghost btn-xs"
                      onClick={() => void removeStockIn(r.id, r.date, r.supplier)}
                    >
                      删
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>盘点记录</h3>
          <span className="sl-sec-hint">
            一次盘点一条。盘错了删掉重盘，倒挤消耗会跟着改。
          </span>
        </div>
        <div className="ent-table-wrap iv-wrap-auto">
          <table className="ent-table iv-table-plain">
            <colgroup>
              <col style={{ width: 108 }} />
              <col style={{ width: 68 }} />
              <col style={{ width: 104 }} />
              <col />
              <col style={{ width: 72 }} />
            </colgroup>
            <thead>
              <tr>
                <th>盘点日</th>
                <th>品项</th>
                <th>折金额</th>
                <th>备注</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {data.counts.length === 0 && (
                <tr>
                  <td colSpan={5} className="pur-empty">
                    还没盘过。点右上角「＋ 盘一次」，填今天数到的数量。
                  </td>
                </tr>
              )}
              {data.counts.map((c) => {
                const amt = countAmount(c, priceMap)
                return (
                  <tr key={c.id}>
                    <td>{c.date}</td>
                    <td className="pur-num">{c.lines.length}</td>
                    <td className="pur-num">{money(amt.amount)}</td>
                    <td className="iv-note">{c.note || '—'}</td>
                    <td>
                      <button
                        className="btn btn-ghost btn-xs"
                        onClick={() => void removeCount(c.id, c.date)}
                      >
                        删
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      {open && (
        <div className="ds-mask" onClick={() => !busy && setOpen(false)}>
          <div className="ds-modal iv-modal" onClick={(e) => e.stopPropagation()}>
            <div className="ds-modal-h">
              <h3>盘一次</h3>
              <button className="ds-x" onClick={() => !busy && setOpen(false)}>
                ×
              </button>
            </div>

            <div className="ds-modal-b">
              <div className="ds-row">
                <label className="ds-field">
                  <span>盘点日</span>
                  <input
                    type="date"
                    value={draftDate}
                    onChange={(e) => setDraftDate(e.target.value)}
                  />
                </label>
                <label className="ds-field ds-field-wide">
                  <span>备注</span>
                  <input
                    value={draftNote}
                    placeholder="月底整库盘 / 只盘了冻货"
                    onChange={(e) => setDraftNote(e.target.value)}
                  />
                </label>
              </div>

              <div className="ds-lines">
                <div className="ds-lines-h">
                  <span>数到的填数量</span>
                  <span className="ds-lines-hint">
                    数多少填多少，一点不剩就填 0；压根不进的空着
                  </span>
                </div>

                <input
                  className="qt-search iv-pick-kw"
                  placeholder="找品名…"
                  value={pickKw}
                  onChange={(e) => setPickKw(e.target.value)}
                />

                <div className="iv-pick-list">
                  {pickList.length === 0 && (
                    <p className="ds-warn">
                      {onlyEmpty && itemTotal > 0
                        ? '全填完了，可以点保存。'
                        : '品档是空的。先去「食材报价表」记几条进价，这里才有东西可盘。'}
                    </p>
                  )}
                  {pickList.map((it) => {
                    const key = priceKey(it.product, it.unit)
                    const raw = qtyMap[key] ?? ''
                    const qty = Number(raw)
                    const hit = priceMap.get(priceKey(it.product, it.unit))
                    const amount = hit && Number.isFinite(qty) && qty > 0 ? hit.price * qty : 0
                    return (
                      <div className="iv-pick" key={key}>
                        <span className="iv-pick-name">
                          {it.product}
                          <i>{it.unit || '—'}</i>
                        </span>
                        <span className="iv-pick-price">{hit ? money(hit.price) : '没报价'}</span>
                        <input
                          className="iv-pick-qty"
                          type="number"
                          min={0}
                          step={0.1}
                          placeholder="—"
                          value={raw}
                          onChange={(e) => setQtyMap({ ...qtyMap, [key]: e.target.value })}
                        />
                        <span className="iv-pick-amount">{amount > 0 ? money(amount) : ''}</span>
                      </div>
                    )
                  })}
                </div>
              </div>

              <div className="ds-preview">
                <span>
                  填了 <b>{draftLines.length}</b> / {itemTotal} 样
                </span>
                <span>
                  折金额 <b>{money(draftTotal)}</b>
                </span>
                {emptyCount > 0 && (
                  <button
                    type="button"
                    className="iv-fill-toggle"
                    onClick={() => setOnlyEmpty((v) => !v)}
                  >
                    {onlyEmpty ? `看全部 ${itemTotal} 样` : `${emptyCount} 样空着，只看没填的`}
                  </button>
                )}
                {draftLines.some((l) => l.price === null) && (
                  <span className="ds-warn">有项没报价，不计金额</span>
                )}
              </div>

              {error && <p className="qt-err">{error}</p>}
            </div>

            <div className="ds-modal-f">
              <button className="btn" onClick={() => setOpen(false)} disabled={busy}>
                取消
              </button>
              <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
                {busy ? '保存中…' : '存这张盘点'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}