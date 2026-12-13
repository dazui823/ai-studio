import { useCallback, useEffect, useState } from 'react'
import type { LedgerSummary, PayableRow } from '../../main/services/ledger.service'
import type { ImportKind, ImportReport } from '../../main/services/ledger-import.service'

const KIND_LABEL: Record<ImportKind, string> = {
  income: '收入账户统计表',
  expense: '支出统计表',
  quotes: '价格对比表'
}

const KIND_HINT: Record<ImportKind, string> = {
  income: '读 Sheet1：营业收入 + 资金流水 + 账户余额',
  expense: '读 6 张账单：进货入账 / 结算 / 上月余欠',
  quotes: '读「1-比价明细」：品项 + 归一单价'
}

function cleanError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e)
  return msg
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '')
    .trim()
}

function money(n: number): string {
  const neg = n < 0
  const s = Math.abs(n).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })
  return `${neg ? '-' : ''}¥${s}`
}

export default function LedgerPanel() {
  const [summary, setSummary] = useState<LedgerSummary | null>(null)
  const [payable, setPayable] = useState<PayableRow[]>([])
  const [reports, setReports] = useState<ImportReport[]>([])
  const [busy, setBusy] = useState<ImportKind | ''>('')
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    const [s, p] = await Promise.all([window.ledgerApi.summary(), window.ledgerApi.payable()])
    setSummary(s)
    setPayable(p)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const doImport = async (kind: ImportKind) => {
    setBusy(kind)
    setError('')
    try {
      const r = await window.ledgerApi.import(kind)
      if ('canceled' in r) return
      setReports((prev) => [r, ...prev].slice(0, 5))
      await refresh()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy('')
    }
  }

  const rows = payable.filter((p) => Math.abs(p.payable) >= 0.01).slice(0, 20)
  const totalPayable = payable.reduce((n, p) => n + p.payable, 0)

  return (
    <div className="project-page">
      <div className="ledger-head">
        <div>
          <h2>经营账本</h2>
          <div className="ledger-sub">
            {summary && summary.salesDays > 0
              ? `数据范围 ${summary.firstDate} ~ ${summary.lastDate}，共 ${summary.salesDays} 天`
              : '还没有数据，先把三张表导进来'}
          </div>
        </div>
      </div>

      <div className="ledger-import-grid">
        {(['income', 'expense', 'quotes'] as ImportKind[]).map((kind) => (
          <div className="ledger-import-card" key={kind}>
            <div className="ledger-import-title">{KIND_LABEL[kind]}</div>
            <div className="ledger-import-hint">{KIND_HINT[kind]}</div>
            <button className="btn" disabled={busy !== ''} onClick={() => void doImport(kind)}>
              {busy === kind ? '读取中…' : '导入'}
            </button>
          </div>
        ))}
      </div>

      {error && <div className="chat-warn">⚠ {error}</div>}

      {reports.map((r, i) => (
        <div className="ledger-report" key={`${r.file}-${i}`}>
          <strong>{r.file}</strong>
          <span>
            {r.kind === 'income' && `销售 ${r.sales} 天`}
            {r.kind === 'expense' && `进货/费用 ${r.purchases} 笔，上月余欠 ${r.openings} 项`}
            {r.kind === 'quotes' && `报价 ${r.quotes} 条`}
          </span>
          {r.warnings.length > 0 && (
            <ul className="ledger-warn-list">
              {r.warnings.map((w, j) => (
                <li key={j}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      ))}

      {summary && (
        <>
          <div className="home-stats">
            <div className="stat-card">
              <div className="stat-num">{money(summary.revenueTotal)}</div>
              <div className="plan-row">营业收入合计</div>
            </div>
            <div className="stat-card">
              <div className="stat-num">{money(summary.purchaseTotal)}</div>
              <div className="plan-row">进货入账合计</div>
            </div>
            <div className="stat-card">
              <div className="stat-num">{money(summary.settleTotal)}</div>
              <div className="plan-row">已结算付款</div>
            </div>
            <div className="stat-card">
              <div className="stat-num">{money(totalPayable)}</div>
              <div className="plan-row">应付未付</div>
            </div>
          </div>

          <section className="panel">
            <h2>营业收入拆分</h2>
            <div className="ledger-split">
              <div>
                <span>餐饮</span>
                <b>{money(summary.revenueDining)}</b>
              </div>
              <div>
                <span>住宿</span>
                <b>{money(summary.revenueLodging)}</b>
              </div>
              <div>
                <span>婚宴大厅</span>
                <b>{money(summary.revenueBanquet)}</b>
              </div>
              <div>
                <span>优惠/赠送/抹零</span>
                <b>{money(summary.discountTotal)}</b>
              </div>
              <div>
                <span>宴请/招待</span>
                <b>{money(summary.hospitalityTotal)}</b>
              </div>
            </div>
            <div className="ledger-note">
              优惠与招待是记录项，不参与营收认定；要看真实到手，用营收减这两项。
            </div>
          </section>

          <section className="panel">
            <h2>应付供货商（前 20）</h2>
            {rows.length === 0 ? (
              <div className="empty">没有未结清的账。</div>
            ) : (
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th>类型</th>
                    <th>供货商 / 项目</th>
                    <th>上月余欠</th>
                    <th>本期进货</th>
                    <th>已结算</th>
                    <th>应付</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={`${p.kind}-${p.supplier}`}>
                      <td>{p.kind}</td>
                      <td>{p.supplier}</td>
                      <td>{money(p.opening)}</td>
                      <td>{money(p.purchase)}</td>
                      <td>{money(p.settle)}</td>
                      <td className={p.payable > 0 ? 'ledger-owe' : ''}>{money(p.payable)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="ledger-note">
              应付款 = 上月余欠 + 本期进货 − 已结算。这是对账口径，和成本口径分开看。
            </div>
          </section>

          <section className="panel">
            <h2>数据底表</h2>
            <div className="ledger-counts">
              <div>销售明细 <b>{summary.salesDays}</b> 天</div>
              <div>进货/费用 <b>{summary.purchaseRows}</b> 笔</div>
              <div>上月余欠 <b>{summary.openingRows}</b> 项</div>
              <div>报价 <b>{summary.quoteRows}</b> 条</div>
              <div>菜品配方 <b>{summary.recipeRows}</b> 道</div>
            </div>
            <div className="ledger-note">
              重复导入同一份文件不会翻倍：按 日期/供货商 覆盖更新。原 Excel 文件只读，不会被改动。
            </div>
          </section>
        </>
      )}
    </div>
  )
}