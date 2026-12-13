import { useEffect, useState } from 'react'
import { useProjectStore } from '../store/project.store'
import { useUiStore } from '../store/ui.store'
import type { ImageRecord } from '../../main/services/image.service'
import type { DashboardData } from '../../main/services/ledger.service'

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
  const [images, setImages] = useState<ImageRecord[]>([])
  const [dataUrls, setDataUrls] = useState<Record<string, string>>({})

  useEffect(() => {
    void (async () => {
      setDash(await window.ledgerApi.dashboard())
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
            <div className="stat-card">
              <div className="stat-num">{money(dash.monthRevenue)}</div>
              <div className="plan-row">本月营业收入</div>
            </div>
            <div className="stat-card">
              <div className="stat-num">{money(dash.monthFoodCost)}</div>
              <div className="plan-row">本月食材 + 酒水</div>
            </div>
            <div className="stat-card">
              <div className="stat-num">{(dash.monthGrossRate * 100).toFixed(1)}%</div>
              <div className="plan-row">本月毛利率</div>
            </div>
            <div className="stat-card">
              <div className="stat-num">{money(dash.monthExpense)}</div>
              <div className="plan-row">本月费用（消耗/工资/餐具）</div>
            </div>
          </div>

          <div className="dash-note">
            毛利率按「进货口径」估算：营收 −（食材 + 酒水）÷ 营收。没扣库存，囤货月份会偏高，
            真实食材成本要每月盘一次库存才准。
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
    </div>
  )
}