import { useEffect, useMemo, useState } from 'react'
import type { SalesView, SalesDay } from '../../main/services/sales.service'
import { avgPrice, refundRate, round2, type SalesLine } from '../../main/services/sales.calc'

function money(n: number): string {
  return n.toFixed(2)
}

function qtyText(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

/** 主进程抛回来的错误带着一串前缀，扒掉只留人话 */
function cleanErr(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  return raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '')
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
}

export default function SalesPanel() {
  const [data, setData] = useState<SalesView | null>(null)
  const [date, setDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** 榜单按什么排：金额还是份数 */
  const [rankBy, setRankBy] = useState<'income' | 'qty'>('income')

  useEffect(() => {
    void (async () => {
      try {
        const v = await window.salesApi.view()
        setData(v)
        setDate(v.days[0]?.date ?? v.today)
      } catch (e) {
        setError(cleanErr(e))
      }
    })()
  }, [])

  const day: SalesDay | null = useMemo(() => {
    if (!data) return null
    return data.days.find((d) => d.date === date) ?? data.days[0] ?? null
  }, [data, date])

  const dishLines: SalesLine[] = useMemo(
    () => (day ? day.lines.filter((l) => !l.nonFood) : []),
    [day]
  )

  const rank = useMemo(() => {
    if (!day) return []
    const base = dishLines.slice().sort((a, b) => {
      if (rankBy === 'qty') return b.qty - a.qty || b.income - a.income
      return b.income - a.income || b.qty - a.qty
    })
    return base.slice(0, 10)
  }, [dishLines, rankBy])

  const rankMax = rank.length > 0 ? (rankBy === 'qty' ? rank[0].qty : rank[0].income) : 0

  const doImport = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const next = await window.salesApi.import()
      // 用户在选文件的框里点了取消
      if (!next) return
      setData(next)
      const latest = next.days[0]?.date
      if (latest) setDate(latest)
    } catch (e) {
      setError(cleanErr(e))
    } finally {
      setBusy(false)
    }
  }

  const removeDay = async (): Promise<void> => {
    if (!day) return
    if (!window.confirm(`删掉 ${day.date} 这天的销售记录？重新导入就回来了。`)) return
    try {
      const next = await window.salesApi.remove(day.date)
      setData(next)
      setDate(next.days[0]?.date ?? next.today)
    } catch (e) {
      setError(cleanErr(e))
    }
  }

  if (!data) {
    return <div className="qt-page">正在读销售数据…</div>
  }

  // 一次都没导入过：别显示一堆 0，直接说清楚要干什么
  if (data.days.length === 0) {
    return (
      <div className="qt-page sv-page">
        <div className="ent-head">
          <div>
            <h2>销售看板</h2>
            <p className="ent-sub">从收银机导一天的账进来，看当天卖了多少、什么卖得最好。</p>
          </div>
        </div>
        <div className="sv-empty">
          <b>还没有数据</b>
          <p>
            去收银机后台导出「菜品综合统计」，营业日期选成<strong>单日</strong>（比如 12/14 到 12/14），
            然后把导出的 Excel 丢进来。
          </p>
          {error && <p className="sv-err">{error}</p>}
          <button className="btn btn-primary" onClick={() => void doImport()} disabled={busy}>
            {busy ? '正在读…' : '导入收银机报表'}
          </button>
        </div>
      </div>
    )
  }

  const d = day as SalesDay
  const foodQty = d.foodQty
  const avg = avgPrice(d.totalIncome, foodQty)
  const rate = refundRate(d.totalQty + d.refundQty, d.refundQty)
  const discountTotal = round2(d.totalAmount - d.totalIncome)

  // 账本那天有营业，但收银机报表没导进来 —— 这种日子最容易漏，得顶在最前面提醒
  const haveDates = new Set(data.days.map((x) => x.date))
  const missingDays = Object.keys(data.ledgerRevenue)
    .filter((dt) => data.ledgerRevenue[dt] > 0 && !haveDates.has(dt))
    .sort((a, b) => b.localeCompare(a))

  return (
    <div className="qt-page sv-page">
      <div className="ent-head">
        <div>
          <h2>销售看板</h2>
          <p className="ent-sub">
            一天一张表，收银机导什么就是什么。份数不算餐具和打包盒，营业额按折后算。
          </p>
        </div>
        <div className="ent-actions">
          <select className="sv-date" value={date} onChange={(e) => setDate(e.target.value)}>
            {data.days.map((x) => (
              <option key={x.date} value={x.date}>
                {x.date}（{money(x.totalIncome)} 元）
              </option>
            ))}
          </select>
          <button className="btn btn-ghost" onClick={() => void removeDay()} title="删掉这一天的记录">
            删这天
          </button>
          <button className="btn btn-primary" onClick={() => void doImport()} disabled={busy}>
            {busy ? '正在读…' : '导入报表'}
          </button>
        </div>
      </div>

      {error && <div className="sv-err-bar">{error}</div>}

      {missingDays.length > 0 && (
        <div className="sv-miss">
          <b>{missingDays.length} 天账本有营收，但没收银机报表</b>
          <span>
            {missingDays.slice(0, 5).map((dt) => dt.slice(5)).join('、')}
            {missingDays.length > 5 ? ` 等 ${missingDays.length} 天` : ''}
          </span>
          <em>去收银机按单日导出，再点右上角「导入报表」</em>
        </div>
      )}

      <div className="pur-stats">
        <div className="pur-stat">
          <span>营业额（折后）</span>
          <strong>{money(d.totalIncome)}</strong>
          <em>
            折前 {money(d.totalAmount)}
            {discountTotal > 0 ? `，优惠 ${money(discountTotal)}` : ''}
          </em>
        </div>
        <div className="pur-stat">
          <span>卖出份数</span>
          <strong>{qtyText(foodQty)}</strong>
          <em>不含餐具、打包盒</em>
        </div>
        <div className="pur-stat">
          <span>单均价</span>
          <strong>{money(avg)}</strong>
          <em>实收 ÷ 份数</em>
        </div>
        <div className={`pur-stat${rate >= 5 ? ' iv-stat-warn' : ''}`}>
          <span>退菜率</span>
          <strong>{rate.toFixed(1)}%</strong>
          <em>
            退 {qtyText(d.refundQty)} 份
            {d.giftQty > 0 ? `，送 ${qtyText(d.giftQty)} 份` : ''}
          </em>
        </div>
      </div>

      {(() => {
        const has = Object.prototype.hasOwnProperty.call(data.ledgerDiscount, d.date)
        const ledgerDisc = has ? data.ledgerDiscount[d.date] : null
        const diff = ledgerDisc === null ? 0 : round2(discountTotal - ledgerDisc)
        return (
          <div className="sv-recon">
            <b>对账</b>
            <span>
              收银机让利 <i>{money(discountTotal)}</i>
            </span>
            <span>
              账本优惠抹零{' '}
              <i className={ledgerDisc === null ? 'sv-recon-miss' : undefined}>
                {ledgerDisc === null ? '没记' : money(ledgerDisc)}
              </i>
            </span>
            {ledgerDisc === null ? (
              <em className="sv-recon-note">
                账本里 {d.date.slice(5)} 没有营收记录，去「录入」补一笔才对得上
              </em>
            ) : diff === 0 ? (
              <em className="sv-recon-ok">两边对得上</em>
            ) : (
              <em className="sv-recon-diff">
                差 {money(Math.abs(diff))}，{diff > 0 ? '收银机让得更多，账本记少了' : '账本记的比收银机多'}
              </em>
            )}
          </div>
        )
      })()}

      <div className="sl-sec-h">
        <h3>卖得最好的 10 样</h3>
        <div className="sv-seg">
          <button
            className={rankBy === 'income' ? 'active' : ''}
            onClick={() => setRankBy('income')}
          >
            按金额
          </button>
          <button className={rankBy === 'qty' ? 'active' : ''} onClick={() => setRankBy('qty')}>
            按份数
          </button>
        </div>
      </div>

      <div className="sv-rank">
        {rank.map((l, i) => {
          const val = rankBy === 'qty' ? l.qty : l.income
          const pct = rankMax > 0 ? Math.max(3, Math.round((val / rankMax) * 100)) : 3
          return (
            <div className="sv-rank-row" key={l.name}>
              <span className={`sv-rank-no${i < 3 ? ' hot' : ''}`}>{i + 1}</span>
              <span className="sv-rank-name" title={l.name}>
                {l.name}
              </span>
              <span className="sv-rank-bar">
                <i style={{ width: `${pct}%` }} />
              </span>
              <span className="sv-rank-val">
                {rankBy === 'qty' ? `${qtyText(l.qty)} 份` : `${money(l.income)} 元`}
              </span>
            </div>
          )
        })}
      </div>

      <div className="sl-sec-h">
        <h3>当天全部</h3>
        <span className="sl-sec-hint">
          共 {d.lines.length} 项。点菜已经扣掉退菜，赠菜单独一列——送了也是真吃了料。
        </span>
      </div>

      <div className="ent-table-wrap iv-table-wrap">
        <table className="ent-table iv-table">
          <colgroup>
            <col style={{ width: 200 }} />
            <col style={{ width: 68 }} />
            <col style={{ width: 68 }} />
            <col style={{ width: 68 }} />
            <col style={{ width: 76 }} />
            <col style={{ width: 82 }} />
            <col style={{ width: 82 }} />
            <col style={{ width: 92 }} />
            <col style={{ width: 82 }} />
          </colgroup>
          <thead>
            <tr>
              <th>菜品</th>
              <th>点菜</th>
              <th>退菜</th>
              <th>赠菜</th>
              <th>实卖</th>
              <th>售价</th>
              <th>让利</th>
              <th>实收</th>
              <th>占比</th>
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l) => {
              const give = round2(l.amount - l.income)
              return (
                <tr key={l.name} className={l.nonFood ? 'sv-row-plain' : undefined}>
                  <td className="sv-name">
                    {l.name}
                    {l.nonFood && <em className="sv-tag">非食材</em>}
                  </td>
                  <td className="pur-num">{qtyText(l.orderedQty)}</td>
                  <td className="pur-num">{l.refundQty > 0 ? qtyText(l.refundQty) : '—'}</td>
                  <td className="pur-num">{l.giftQty > 0 ? qtyText(l.giftQty) : '—'}</td>
                  <td className="pur-num">{qtyText(l.qty)}</td>
                  <td className="pur-num">{l.qty > 0 ? money(l.amount / l.qty) : '—'}</td>
                  <td className="pur-num sv-give">{give > 0 ? money(give) : '—'}</td>
                  <td className="pur-num">{money(l.income)}</td>
                  <td className="pur-num">
                    {d.totalIncome > 0 ? `${((l.income / d.totalIncome) * 100).toFixed(1)}%` : '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <p className="sv-foot">数据来自 {d.source || '收银机'} ，导入于 {new Date(d.importedAt).toLocaleString('zh-CN')}</p>
    </div>
  )
}