import { useCallback, useEffect, useState } from 'react'
import StatCard from './StatCard'
import type { LedgerSummary, PayableRow } from '../../main/services/ledger.service'
import type {
  ImportKind,
  ImportPreview,
  ImportReport
} from '../../main/services/ledger-import.service'
import type { WritebackPreview } from '../../main/services/ledger-writeback.service'
import type { ExpenseCell, ExpenseDecision, ExpensePreview } from '../../main/services/expense-writeback.service'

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

/** 哪几张表支持「写回到表」 */
const CAN_WRITE_BACK: Record<ImportKind, boolean> = {
  income: true,
  expense: true,
  quotes: false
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

const cellKey = (c: ExpenseCell): string => `${c.sheet}|${c.ref}`

export type LedgerFocus = 'income' | 'expense' | 'quotes' | 'workbook'

/**
 * 不传 focus = 原来的「导入」整页（留着给调试用）。
 * 传了 focus = 只渲染那一块，挂到对应看板里去。
 */
export default function LedgerPanel({ focus }: { focus?: LedgerFocus } = {}) {
  const all = !focus
  const showWb = all || focus === 'workbook'
  const shownKinds: ImportKind[] = all
    ? (['income', 'expense', 'quotes'] as ImportKind[])
    : (['income', 'expense', 'quotes'] as ImportKind[]).filter((k) => k === focus)

  const [summary, setSummary] = useState<LedgerSummary | null>(null)
  const [payable, setPayable] = useState<PayableRow[]>([])
  const [reports, setReports] = useState<ImportReport[]>([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [outMsg, setOutMsg] = useState('')
  const [exporting, setExporting] = useState(false)
  const [wbBusy, setWbBusy] = useState(false)
  const [wbPv, setWbPv] = useState<Awaited<
    ReturnType<typeof window.workbookApi.previewImport>
  > | null>(null)

  /** 导入方向：预览弹窗 */
  const [importPv, setImportPv] = useState<ImportPreview | null>(null)
  /** 写回方向：收入表 / 支出表两套预览 */
  const [incPv, setIncPv] = useState<WritebackPreview | null>(null)
  const [expPv, setExpPv] = useState<ExpensePreview | null>(null)
  const [expChoice, setExpChoice] = useState<Record<string, number | null>>({})

  const refresh = useCallback(async () => {
    const [s, p] = await Promise.all([window.ledgerApi.summary(), window.ledgerApi.payable()])
    setSummary(s)
    setPayable(p)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  /** 写回支出表用哪个月：跟着账本最后一天走 */
  const month = summary?.lastDate ? summary.lastDate.slice(0, 7) : new Date().toISOString().slice(0, 7)

  /* ---------------- 导出：软件 → 整本 Excel ---------------- */

  const handleExport = async () => {
    setExporting(true)
    setError('')
    setOutMsg('')
    try {
      const r = await window.workbookApi.export()
      if (r.canceled) return
      if (!r.ok) {
        setError(r.error || '导出失败')
        return
      }
      setOutMsg(`已导出 ${r.sheets} 张表、${r.rows} 行 → ${r.file}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setExporting(false)
    }
  }

  /* ---------------- 整本工作簿：先看清楚再写 ---------------- */

  const handleWbPreview = async () => {
    setWbBusy(true)
    setError('')
    setOutMsg('')
    setWbPv(null)
    try {
      const r = await window.workbookApi.previewImport()
      if (r.canceled) return
      if (!r.ok) {
        setError(r.error || '读不了这个文件')
        return
      }
      setWbPv(r)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setWbBusy(false)
    }
  }

  const handleWbCommit = async () => {
    if (!wbPv?.file) return
    setWbBusy(true)
    setError('')
    try {
      const r = await window.workbookApi.runImport(wbPv.file)
      if (!r.ok) {
        setError(r.error || '导入失败')
        return
      }
      setWbPv(null)
      setOutMsg(`已导入 ${r.totalAdd} 条，改动的文件都留了 .bak-import 备份`)
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setWbBusy(false)
    }
  }

  /* ---------------- 方向一：表 → 软件 ---------------- */

  const startImport = async (kind: ImportKind) => {
    setBusy(`in-${kind}`)
    setError('')
    setOutMsg('')
    try {
      const r = await window.ledgerApi.previewImport(kind)
      if ('canceled' in r) return
      if (!r.ok) {
        setError(r.error ?? '读不了这张表')
        return
      }
      setImportPv(r)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy('')
    }
  }

  const confirmImport = async () => {
    if (!importPv?.token) return
    setBusy('in-commit')
    try {
      const r = await window.ledgerApi.commitImport(importPv.token)
      setImportPv(null)
      if ('error' in r) {
        setError(r.error)
        return
      }
      setReports((prev) => [r, ...prev].slice(0, 5))
      await refresh()
    } finally {
      setBusy('')
    }
  }

  /* ---------------- 方向二：软件 → 表 ---------------- */

  const startWriteBack = async (kind: ImportKind) => {
    if (!CAN_WRITE_BACK[kind]) return
    setBusy(`out-${kind}`)
    setError('')
    setOutMsg('')
    try {
      if (kind === 'income') {
        const p = await window.ledgerApi.previewWriteback()
        if (!p.ok) {
          setError(p.error ?? '读不了收入表')
          return
        }
        if (!p.diffs || p.diffs.length === 0) {
          setOutMsg(`收入表跟账本这 ${p.days ?? 0} 天已经一致，没有要写的格子。`)
          return
        }
        setIncPv(p)
        return
      }

      let p = await window.expenseApi.preview(month)
      if (!p.ok && (p.error ?? '').includes('还没指定支出表')) {
        const picked = await window.expenseApi.pick()
        if (!('file' in picked)) return
        p = await window.expenseApi.preview(month)
      }
      if (!p.ok) {
        setError(p.error ?? '读不了支出表')
        return
      }
      const cells = p.cells ?? []
      if (cells.length === 0) {
        setOutMsg(`${month} 没有可写的进货。`)
        return
      }
      if ((p.conflictCount ?? 0) === 0) {
        await commitExpense(
          cells.map((c) => ({ sheet: c.sheet, ref: c.ref, next: c.next }))
        )
        return
      }
      const init: Record<string, number | null> = {}
      for (const c of cells) init[cellKey(c)] = c.conflict ? null : c.next
      setExpChoice(init)
      setExpPv(p)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy('')
    }
  }

  const commitExpense = async (decisions: ExpenseDecision[]) => {
    setBusy('out-commit')
    try {
      const res = await window.expenseApi.commit(decisions)
      setExpPv(null)
      if (res.ok) {
        setOutMsg(
          `支出表写了 ${res.written} 格${res.kept ? `，保留原值 ${res.kept} 格` : ''}。备份：${res.backup}`
        )
        await refresh()
      } else {
        setError(`写支出表失败：${res.error}`)
      }
    } finally {
      setBusy('')
    }
  }

  const confirmWriteBack = async () => {
    if (incPv?.diffs) {
      const dates = Array.from(new Set(incPv.diffs.map((d) => d.date)))
      setBusy('out-commit')
      try {
        const w = await window.ledgerApi.runWriteback(dates)
        setIncPv(null)
        if (w.ok) {
          setOutMsg(`收入表写了 ${w.rows} 天。备份：${w.backup ?? '—'}`)
          await refresh()
        } else {
          setError(`写收入表失败：${w.error ?? '原因不明'}`)
        }
      } finally {
        setBusy('')
      }
      return
    }
    if (expPv?.cells) {
      await commitExpense(
        expPv.cells.map((c) => ({ sheet: c.sheet, ref: c.ref, next: expChoice[cellKey(c)] ?? null }))
      )
    }
  }

  const setAllExpConflicts = (useNew: boolean) => {
    if (!expPv?.cells) return
    const next: Record<string, number | null> = {}
    for (const c of expPv.cells) next[cellKey(c)] = c.conflict ? (useNew ? c.next : null) : c.next
    setExpChoice(next)
  }

  const rows = payable.filter((p) => Math.abs(p.payable) >= 0.01).slice(0, 20)
  const totalPayable = payable.reduce((n, p) => n + p.payable, 0)

  return (
    <div className={all ? 'project-page' : 'ledger-focus'}>
      {all && (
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
      )}

      {all && (
        <div className="ledger-dir-tip">
          这一页管「表和软件怎么对齐」，两个方向都先说清楚要改什么，你点了确认才动。
          <b>从表导入</b>=表覆盖软件；<b>写回到表</b>=软件覆盖表。
        </div>
      )}

      {showWb && (
        <div className="ledger-export">
          <div>
            <div className="ledger-export-title">整本工作簿（12 张表）</div>
            <div className="ledger-export-hint">
              收入日报 · 支出明细 · 上月余欠 · 报价 · 库存品档 · 盘点单 · 菜品 · 菜品用料 · 销售日报 · 员工与工资 · 贷款 · 供货商汇总。
              每张表首行冻结。导出去改完，用「导入整本」导回来，先看清要写多少条再动手。
            </div>
          </div>
          <div className="ledger-export-btns">
            <button className="btn btn-primary" disabled={exporting} onClick={() => void handleExport()}>
              {exporting ? '生成中…' : '导出整本 Excel'}
            </button>
            <button className="btn btn-ghost" disabled={wbBusy} onClick={() => void handleWbPreview()}>
              {wbBusy ? '读取中…' : '← 导入整本 Excel'}
            </button>
          </div>
        </div>
      )}

      {wbPv && (
        <div className="wb-pv">
          <div className="wb-pv-head">
            <strong>{wbPv.file}</strong>
            <span>
              共 {wbPv.plans.length} 张表、{wbPv.totalAdd} 条要写
            </span>
          </div>
          <table className="wb-pv-table">
            <thead>
              <tr>
                <th>sheet</th>
                <th>写到哪</th>
                <th>条数</th>
                <th>跳过</th>
              </tr>
            </thead>
            <tbody>
              {wbPv.plans.map((p) => (
                <tr key={p.sheet}>
                  <td>{p.sheet}</td>
                  <td>{p.target}</td>
                  <td>{p.add}</td>
                  <td>{p.skip || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {wbPv.plans.some((p) => p.warnings.length > 0) && (
            <ul className="ledger-warn-list">
              {wbPv.plans.flatMap((p) =>
                p.warnings.map((w, i) => <li key={`${p.sheet}-${i}`}>{w}</li>)
              )}
            </ul>
          )}
          {wbPv.warnings.length > 0 && (
            <ul className="ledger-warn-list">
              {wbPv.warnings.map((w, i) => (
                <li key={`g-${i}`}>{w}</li>
              ))}
            </ul>
          )}
          <div className="wb-pv-actions">
            <button className="btn btn-primary" disabled={wbBusy} onClick={() => void handleWbCommit()}>
              {wbBusy ? '写入中…' : `确认导入 ${wbPv.totalAdd} 条`}
            </button>
            <button className="btn btn-ghost" disabled={wbBusy} onClick={() => setWbPv(null)}>
              取消
            </button>
            <span className="wb-pv-note">写之前会把这些 json 各留一份 .bak-import 备份</span>
          </div>
        </div>
      )}

      <div className="ledger-import-grid">
        {shownKinds.map((kind) => (
          <div className="ledger-import-card" key={kind}>
            <div className="ledger-import-title">{KIND_LABEL[kind]}</div>
            <div className="ledger-import-hint">{KIND_HINT[kind]}</div>
            <div className="ledger-dir">
              <button
                className="btn btn-ghost"
                disabled={busy !== ''}
                onClick={() => void startImport(kind)}
              >
                {busy === `in-${kind}` ? '读取中…' : '← 从表导入'}
              </button>
              {CAN_WRITE_BACK[kind] && (
                <button
                  className="btn btn-ghost"
                  disabled={busy !== ''}
                  onClick={() => void startWriteBack(kind)}
                >
                  {busy === `out-${kind}` ? '比对中…' : '写回到表 →'}
                </button>
              )}
            </div>
            {!CAN_WRITE_BACK[kind] && (
              <div className="ledger-dir-note">只读价库，不回写原件。</div>
            )}
          </div>
        ))}
      </div>

      {error && <div className="chat-warn">⚠ {error}</div>}
      {outMsg && <div className="ledger-note">{outMsg}</div>}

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

      {all && summary && (
        <>
          <div className="home-stats">
            <StatCard
              tone="primary"
              label="营业收入合计"
              value={money(summary.revenueTotal)}
              sub="餐饮 + 住宿 + 婚宴"
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M8 9l4 6 4-6" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M8 15h8" strokeLinecap="round" />
                </svg>
              }
            />
            <StatCard
              tone="warn"
              label="进货入账合计"
              value={money(summary.purchaseTotal)}
              sub="供货商进货"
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
              label="已结算付款"
              value={money(summary.settleTotal)}
              sub="已经付出去的钱"
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M20 6L9 17l-5-5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              }
            />
            <StatCard
              tone="danger"
              label="应付未付"
              value={money(totalPayable)}
              sub="余欠 + 累计 − 已结"
              icon={
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M12 8v5" strokeLinecap="round" />
                  <circle cx="12" cy="16.2" r="0.9" fill="currentColor" stroke="none" />
                </svg>
              }
            />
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

      {/* ---------- 导入防线：表 → 软件 ---------- */}
      {importPv && (
        <div className="ent-mask" onClick={() => (busy ? null : setImportPv(null))}>
          <div className="ent-dialog exp-dialog" onClick={(e) => e.stopPropagation()}>
            <h3>
              {KIND_LABEL[importPv.kind ?? 'income']} · {importPv.file}
            </h3>
            <p className="exp-lead">
              这张表能读进 <b>{importPv.total ?? 0}</b> 条。跟软件现在存的比：
              <b>{importPv.changeCount ?? 0}</b> 处会改，
              <b>{importPv.addCount ?? 0}</b> 处是新增。
              <span className="exp-warn">
                {' '}
                确认后就是「表覆盖软件」——软件里跟表不一样的地方会被换掉。表里没有的天不会删。
              </span>
            </p>
            {importPv.warnings && importPv.warnings.length > 0 && (
              <ul className="ledger-warn-list">
                {importPv.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}

            <div className="exp-list">
              <div className="exp-row exp-head">
                <span>对象</span>
                <span>项目</span>
                <span>类型</span>
                <span>软件现值</span>
                <span>表里的值</span>
                <span>差</span>
              </div>
              {(importPv.diffs ?? []).slice(0, 200).map((d, i) => (
                <div className="exp-row" key={`${d.key}-${d.field}-${i}`}>
                  <span>{d.label}</span>
                  <span className="exp-name">{d.field}</span>
                  <span className="exp-ref">{d.kind === 'add' ? '新增' : '改动'}</span>
                  <span className="exp-old">{d.old === '' ? '(无)' : d.old}</span>
                  <span className="exp-new">{d.next}</span>
                  <span className="exp-ref">
                    {d.old === '' ? '—' : (Number(d.next) - Number(d.old)).toFixed(2)}
                  </span>
                </div>
              ))}
              {(importPv.diffs ?? []).length === 0 && (
                <div className="exp-row">
                  <span className="exp-ref">没有差异，这张表跟软件一致。</span>
                </div>
              )}
              {(importPv.diffs ?? []).length > 200 && (
                <div className="exp-row">
                  <span className="exp-ref">还有 {(importPv.diffs ?? []).length - 200} 处没列出来…</span>
                </div>
              )}
            </div>

            <div className="ent-dialog-foot exp-foot">
              <span className="exp-gap" />
              <button className="btn btn-ghost" onClick={() => setImportPv(null)}>
                取消
              </button>
              <button className="btn" onClick={() => void confirmImport()} disabled={busy !== ''}>
                {busy === 'in-commit' ? '导入中…' : '确认导入'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------- 写回防线：软件 → 收入表 ---------- */}
      {incPv?.diffs && (
        <div className="ent-mask" onClick={() => (busy ? null : setIncPv(null))}>
          <div className="ent-dialog exp-dialog" onClick={(e) => e.stopPropagation()}>
            <h3>
              写收入表 · 要改 {new Set(incPv.diffs.map((d) => d.date)).size} 天、
              {incPv.diffs.length} 格
            </h3>
            <p className="exp-lead">
              左边是表里现在的数，右边是软件里的数，不一样才列出来。写之前自动把原表复制到「备份」文件夹。
              <span className="exp-warn">
                {' '}
                如果这些数是你刚在 WPS 里改的，别点确认——那种情况应该走「从表导入」。
              </span>
            </p>
            <div className="exp-list">
              <div className="exp-row exp-head">
                <span>日期</span>
                <span>列</span>
                <span>行</span>
                <span>表里现值</span>
                <span>软件值</span>
                <span>差</span>
              </div>
              {incPv.diffs.slice(0, 200).map((d) => (
                <div className="exp-row" key={`${d.date}-${d.col}`}>
                  <span>{d.date.slice(5)}</span>
                  <span className="exp-name">{d.label}</span>
                  <span className="exp-ref">第{d.row}行</span>
                  <span className="exp-old">{d.old === '' ? '(空)' : d.old}</span>
                  <span className="exp-new">{d.next.toFixed(2)}</span>
                  <span className="exp-ref">
                    {d.old === '' ? '新增' : (d.next - Number(d.old)).toFixed(2)}
                  </span>
                </div>
              ))}
              {incPv.diffs.length > 200 && (
                <div className="exp-row">
                  <span className="exp-ref">还有 {incPv.diffs.length - 200} 格没列出来…</span>
                </div>
              )}
            </div>
            <div className="ent-dialog-foot exp-foot">
              <span className="exp-gap" />
              <button className="btn btn-ghost" onClick={() => setIncPv(null)}>
                取消
              </button>
              <button className="btn" onClick={() => void confirmWriteBack()} disabled={busy !== ''}>
                {busy === 'out-commit' ? '写入中…' : '确认写入'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------- 写回防线：软件 → 支出表 ---------- */}
      {expPv?.cells && (
        <div className="ent-mask" onClick={() => (busy ? null : setExpPv(null))}>
          <div className="ent-dialog exp-dialog" onClick={(e) => e.stopPropagation()}>
            <h3>写支出表 · {expPv.conflictCount} 格跟表里原来的数不一样</h3>
            <p className="exp-lead">
              共 {expPv.cells.length} 格要写，其中 {expPv.conflictCount} 格表里原来就有数。
              下面只列有冲突的，默认「保留原值」，想用软件这边的数就点一下。
              {expPv.unknown && expPv.unknown.length > 0 && (
                <span className="exp-warn">
                  {' '}
                  另有 {expPv.unknown.length} 个供货商表里找不到，不写：{expPv.unknown.slice(0, 4).join('、')}
                  {expPv.unknown.length > 4 ? ' 等' : ''}
                </span>
              )}
            </p>
            <div className="exp-list">
              <div className="exp-row exp-head">
                <span>日期</span>
                <span>供货商</span>
                <span>格子</span>
                <span>表里原值</span>
                <span>软件值</span>
                <span>用哪个</span>
              </div>
              {expPv.cells
                .filter((c) => c.conflict)
                .map((c) => {
                  const k = cellKey(c)
                  const useNew = expChoice[k] !== null
                  return (
                    <div className="exp-row" key={k}>
                      <span>{c.date.slice(5)}</span>
                      <span className="exp-name">{c.supplier}</span>
                      <span className="exp-ref">
                        {c.sheet} {c.ref}
                      </span>
                      <span className="exp-old">{c.formula ? `公式 ${c.formula}` : c.old}</span>
                      <span className="exp-new">{c.next.toFixed(2)}</span>
                      <span className="exp-pick">
                        <button
                          className={`exp-opt${useNew ? ' on' : ''}`}
                          onClick={() => setExpChoice((p) => ({ ...p, [k]: c.next }))}
                        >
                          软件
                        </button>
                        <button
                          className={`exp-opt${useNew ? '' : ' on'}`}
                          onClick={() => setExpChoice((p) => ({ ...p, [k]: null }))}
                        >
                          原值
                        </button>
                      </span>
                    </div>
                  )
                })}
            </div>
            <div className="ent-dialog-foot exp-foot">
              <button className="btn btn-ghost" onClick={() => setAllExpConflicts(true)}>
                冲突全部用软件值
              </button>
              <button className="btn btn-ghost" onClick={() => setAllExpConflicts(false)}>
                冲突全部保留
              </button>
              <span className="exp-gap" />
              <button className="btn btn-ghost" onClick={() => setExpPv(null)}>
                取消
              </button>
              <button className="btn" onClick={() => void confirmWriteBack()} disabled={busy !== ''}>
                {busy === 'out-commit' ? '写入中…' : '确认写入'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}