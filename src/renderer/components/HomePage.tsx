import { useEffect, useState } from 'react'
import { useProjectStore } from '../store/project.store'
import { useUiStore } from '../store/ui.store'
import DailyRevenueChart from './DailyRevenueChart'
import SupplierRank from './SupplierRank'
import StatCard from './StatCard'
import DonutChart from './DonutChart'
import LedgerPanel from './LedgerPanel'
import type { ImageRecord } from '../../main/services/image.service'
import type { DashboardData, LedgerData } from '../../main/services/ledger.service'

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function money(n: number): string {
  const neg = n < 0
  const s = Math.abs(n).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })
  return `${neg ? '-' : ''}¥${s}`
}

function weekday(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  if (!y || !m || !d) return ''
  return WEEK[new Date(y, m - 1, d).getDay()]
}

export default function HomePage() {
  const setView = useUiStore((s) => s.setView)
  const projects = useProjectStore((s) => s.projects)
  const [dash, setDash] = useState<DashboardData | null>(null)
  const [ledger, setLedger] = useState<LedgerData | null>(null)
  const [images, setImages] = useState<ImageRecord[]>([])
  const [dataUrls, setDataUrls] = useState<Record<string, string>>({})

  useEffect(() => {
    void (async () => {
      const [d, led] = await Promise.all([window.ledgerApi.dashboard(), window.ledgerApi.get()])
      setDash(d)
      setLedger(led)
      const list = await window.imageApi.listAll()
      const urls: Record<string, string> = {}
      for (const r of list) {
        urls[r.id] = await window.imageApi.dataUrl(r.file)
      }
      setImages(list)
      setDataUrls(urls)
    })()
  }, [])

  const recent = [...images].sort((a, b) => b.createdAt - a.createdAt).slice(0, 6)
  const fmt = (ts: number) => new Date(ts).toLocaleDateString('zh-CN')

  const snap = dash
    ? dash.hasToday
      ? { ...dash.todaySnapshot, isToday: true }
      : dash.lastSnapshot
        ? { ...dash.lastSnapshot, isToday: false }
        : { ...dash.todaySnapshot, isToday: true }
    : null

  // 本月每日营收 + 供货商进货排行，都从账本全量在前端聚合，不动主进程
  const charts = (() => {
    if (!dash || !ledger) return { daily: [], rank: [] }
    const month = dash.month
    const [y, m] = month.split('-').map(Number)
    const daysInMonth = new Date(y, m, 0).getDate()

    const revByDate: Record<string, number> = {}
    for (const s of ledger.sales) {
      if (!s.date.startsWith(month)) continue
      revByDate[s.date] = (s.dining ?? 0) + (s.lodging ?? 0) + (s.banquet ?? 0)
    }
    const daily = Array.from({ length: daysInMonth }, (_, i) => {
      const date = `${month}-${String(i + 1).padStart(2, '0')}`
      return { date, revenue: revByDate[date] ?? 0 }
    })

    // 只画到「今天」为止（本月）；不是本月就画整月，避免后面一长条空白
    let shown = daily
    if (dash.today.startsWith(month)) {
      const todayDay = Number(dash.today.slice(8, 10))
      if (todayDay > 0 && todayDay < daysInMonth) shown = daily.slice(0, todayDay)
    }

    // 只算真正的供货商进货，工资/电费/房租这些属于消耗成本，不进这张榜
    const SUPPLIER_KINDS = ['食材', '酒水', '餐具']
    const supMap: Record<string, number> = {}
    for (const p of ledger.purchases) {
      if (!p.date.startsWith(month) || !(p.amount > 0)) continue
      if (!SUPPLIER_KINDS.includes(p.kind)) continue
      supMap[p.supplier] = (supMap[p.supplier] ?? 0) + p.amount
    }
    const rank = Object.entries(supMap)
      .map(([name, amount]) => ({ name, amount }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 6)

    return { daily: shown, rank }
  })()

  // 统计卡要的：本月/上月对比 + 每日迷你趋势
  const stats = (() => {
    if (!dash || !ledger) return null
    const month = dash.month
    const [y, m] = month.split('-').map(Number)
    const prevDate = new Date(y, m - 2, 1)
    const prevMonth = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`

    const agg = (ym: string) => {
      let rev = 0
      let food = 0
      for (const s of ledger.sales) {
        if (s.date.startsWith(ym)) rev += (s.dining ?? 0) + (s.lodging ?? 0) + (s.banquet ?? 0)
      }
      for (const p of ledger.purchases) {
        if (p.date.startsWith(ym) && (p.kind === '食材' || p.kind === '酒水')) food += p.amount
      }
      return { rev, food }
    }

    const cur = agg(month)
    const prev = agg(prevMonth)
    const pct = (c: number, p: number) => (p > 0 ? ((c - p) / p) * 100 : null)

    // 每日进货 / 每日费用，按图表同一套日期序列对齐
    const foodByDate: Record<string, number> = {}
    const expByDate: Record<string, number> = {}
    for (const p of ledger.purchases) {
      if (!p.date.startsWith(month) || !(p.amount > 0)) continue
      if (p.kind === '食材' || p.kind === '酒水') {
        foodByDate[p.date] = (foodByDate[p.date] ?? 0) + p.amount
      } else {
        expByDate[p.date] = (expByDate[p.date] ?? 0) + p.amount
      }
    }

    return {
      revDelta: pct(cur.rev, prev.rev),
      foodDelta: pct(cur.food, prev.food),
      sparkRev: charts.daily.map((d) => d.revenue),
      sparkFood: charts.daily.map((d) => foodByDate[d.date] ?? 0),
      sparkGross: charts.daily.map((d) => d.revenue - (foodByDate[d.date] ?? 0)),
      sparkExpense: charts.daily.map((d) => expByDate[d.date] ?? 0)
    }
  })()

  // 本月营收构成：餐饮 / 住宿 / 婚宴
  const donut = (() => {
    if (!ledger || !dash) return { total: 0, slices: [] as { label: string; value: number }[] }
    const m = dash.month
    let dining = 0
    let lodging = 0
    let banquet = 0
    for (const s of ledger.sales) {
      if (!s.date.startsWith(m)) continue
      dining += s.dining ?? 0
      lodging += s.lodging ?? 0
      banquet += s.banquet ?? 0
    }
    const slices = [
      { label: '餐饮', value: dining },
      { label: '住宿', value: lodging },
      { label: '婚宴', value: banquet }
    ].filter((x) => x.value > 0)
    return { total: dining + lodging + banquet, slices }
  })()

  return (
    <div className="project-page">
      {dash && snap && (
        <>
          <div className="dash-hero">
            <div className="dash-hero-main">
              <div className="dash-date">
                {snap.isToday ? '' : '最近录入 '}
                {snap.date} {weekday(snap.date)}
              </div>
              <div className="dash-big">{money(snap.revenue)}</div>
              <div className="dash-label">{snap.isToday ? '今日营业收入' : '当日营业收入'}</div>
              <div className="dash-hero-sub">
                <span>食材 {money(snap.foodCost)}</span>
                <span>费用 {money(snap.expense)}</span>
              </div>
              {!dash.hasToday && (
                <div className="dash-tip">
                  今天还没录入{dash.lastDate ? `，最后一条是 ${dash.lastDate}` : ''}
                </div>
              )}
            </div>
            <div className="dash-hero-side">
              <div className="dash-mini">
                <span>账户余额</span>
                <b>{money(dash.balance.total)}</b>
                <em>
                  微信 {money(dash.balance.wechat)} · 支付宝 {money(dash.balance.alipay)} · 现金{' '}
                  {money(dash.balance.cash)}
                </em>
              </div>
              <div className="dash-mini">
                <span>应付未付</span>
                <b>{money(dash.payableTotal)}</b>
                <em>上月余欠 + 本期进货 − 已结算</em>
              </div>
            </div>
          </div>

          {dash.alerts.length > 0 && (
            <div className="dash-alerts">
              {dash.alerts.map((a, i) => (
                <div key={i} className={`dash-alert ${a.level}`}>
                  <strong>{a.title}</strong>
                  <span>{a.detail}</span>
                </div>
              ))}
            </div>
          )}

          <div className="home-stats">
            <StatCard
              tone="primary"
              label="本月营业收入"
              value={money(dash.monthRevenue)}
              delta={stats?.revDelta}
              sub={stats?.revDelta != null ? '较上月' : '本月累计'}
              spark={stats?.sparkRev}
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <path d="M7 4.5l5 7 5-7" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M12 11.5V20" strokeLinecap="round" />
                  <path d="M7.6 13.6h8.8" strokeLinecap="round" />
                  <path d="M7.6 16.4h8.8" strokeLinecap="round" />
                </svg>
              }
            />
            <StatCard
              tone="warn"
              label="本月食材 + 酒水"
              value={money(dash.monthFoodCost)}
              delta={stats?.foodDelta}
              sub={stats?.foodDelta != null ? '较上月' : '直接成本'}
              spark={stats?.sparkFood}
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M3 6h2l2.4 10.2a2 2 0 0 0 2 1.6h7.2a2 2 0 0 0 2-1.6L20 8H6" strokeLinecap="round" strokeLinejoin="round" />
                  <circle cx="9.5" cy="20" r="1.3" />
                  <circle cx="17" cy="20" r="1.3" />
                </svg>
              }
            />
            <StatCard
              tone="success"
              label="本月毛利率"
              value={`${(dash.monthGrossRate * 100).toFixed(1)}%`}
              sub="进货口径估算"
              spark={stats?.sparkGross}
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M12 3a9 9 0 1 0 9 9h-9V3z" strokeLinejoin="round" />
                  <path d="M15 3.6A9 9 0 0 1 20.4 9H15V3.6z" strokeLinejoin="round" />
                </svg>
              }
            />
            <StatCard
              tone="danger"
              label="本月费用"
              value={money(dash.monthExpense)}
              sub="消耗 + 工资 + 餐具"
              spark={stats?.sparkExpense}
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <rect x="3" y="6" width="18" height="13" rx="2.5" />
                  <path d="M3 10h18" strokeLinecap="round" />
                  <path d="M7 15h4" strokeLinecap="round" />
                </svg>
              }
            />
          </div>

          <div className="dash-note">
            毛利率按「进货口径」估算：营收 −（食材 + 酒水）÷ 营收。没扣库存，囤货月份会偏高，
            真实食材成本要每月盘一次库存才准。
          </div>

          <div className="dash-charts">
            <section className="panel">
              <h2>本月每日营收</h2>
              <DailyRevenueChart days={charts.daily} />
            </section>
            <section className="panel">
              <h2>进货排行</h2>
              <SupplierRank rows={charts.rank} />
            </section>
            <section className="panel">
              <h2>本月营收构成</h2>
              {donut.slices.length === 0 ? (
                <div className="donut-empty">本月还没录营收</div>
              ) : (
                <DonutChart
                  slices={donut.slices}
                  centerLabel="营收合计"
                  centerValue={money(donut.total)}
                />
              )}
            </section>
          </div>
        </>
      )}

      <div className="home-quick">
        <button className="btn" onClick={() => setView('账本')}>
          账本
        </button>
        <button className="btn btn-ghost" onClick={() => setView('项目')}>
          项目（{projects.length}）
        </button>
        <button className="btn btn-ghost" onClick={() => setView('素材库')}>
          素材库
        </button>
        <button className="btn btn-ghost" onClick={() => setView('录制')}>
          录制
        </button>
        <button className="btn btn-ghost" onClick={() => setView('剪辑')}>
          剪辑
        </button>
        <button className="btn btn-ghost" onClick={() => setView('对话')}>
          对话
        </button>
      </div>

      <section className="panel">
        <h2>最近封面图</h2>
        {recent.length === 0 ? (
          <div className="empty">还没有封面图，生成方案后可出图。</div>
        ) : (
          <div className="material-grid">
            {recent.map((r) => (
              <div className="material-card" key={r.id}>
                {dataUrls[r.id] ? <img src={dataUrls[r.id]} alt={r.prompt} /> : null}
                <div className="material-meta">{fmt(r.createdAt)}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <h2>整本工作簿</h2>
        <LedgerPanel focus="workbook" />
      </section>
    </div>
  )
}