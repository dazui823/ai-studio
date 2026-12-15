import { ipcMain, dialog } from 'electron'
import ExcelJS from 'exceljs'
import { basename } from 'node:path'
import {
  readLedger,
  writeLedger,
  type LedgerData,
  type OpeningBalance,
  type PayKind,
  type PurchaseItem,
  type QuoteItem,
  type SalesDay
} from './ledger.service'
import { logInfo, reportError } from './logger.service'
import { saveWritebackConfig } from './ledger-writeback.service'
import { getActiveProjectFolder } from './db.service'

/**
 * Excel 导入（3.1-M1）
 *
 * 只读原文件，一个字节都不写回。导入是幂等的：
 * - 销售按日期覆盖（一天一条）
 * - 进货按 日期+类型+供货商 覆盖
 * - 上月余欠按 月份+类型+供货商 覆盖
 * - 报价按 分类+品项+规格 覆盖
 * 同一个文件重复导入不会翻倍。
 */

export type ImportKind = 'income' | 'expense' | 'quotes'

export interface ImportReport {
  kind: ImportKind
  file: string
  sales: number
  purchases: number
  openings: number
  quotes: number
  warnings: string[]
}

/** 支出表里 sheet 名 → 支出类型 */
const EXPENSE_SHEETS: { name: string; kind: PayKind }[] = [
  { name: '厨房供货商账单①', kind: '食材' },
  { name: '厨房供货商账单②', kind: '食材' },
  { name: '前厅供货商账单', kind: '酒水' },
  { name: '消耗成本', kind: '消耗' },
  { name: '工资', kind: '工资' },
  { name: '餐具', kind: '餐具' }
]

/** 这些表头不是供货商，跳过 */
const NOT_SUPPLIER = new Set([
  '日期',
  '当日合计',
  '当月累计',
  '结算总额',
  '总计',
  '结算'
])

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function fmtUTC(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}

/** 单元格 → 日期字符串（YYYY-MM-DD），认不出返回 null。 */
function cellDate(cell: ExcelJS.Cell | undefined): string | null {
  if (!cell) return null
  const v = cell.value as unknown
  if (v instanceof Date) {
    return fmtUTC(v)
  }
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    // Excel 1900 日期序列号
    const ms = Math.round((v - 25569) * 86400 * 1000)
    return fmtUTC(new Date(ms))
  }
  const t = cell.text?.trim() ?? ''
  const m = t.match(/(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})/)
  if (m) return `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`
  return null
}

function cellText(cell: ExcelJS.Cell | undefined): string {
  if (!cell) return ''
  // 合并单元格的从属格有时会带着坏掉的 master，cell.text 会抛 null.toString
  try {
    return (cell.text ?? '').trim()
  } catch {
    const v = cell.value as unknown
    if (v == null) return ''
    if (typeof v === 'string') return v.trim()
    if (typeof v === 'number') return String(v)
    const rich = v as { richText?: { text: string }[]; result?: unknown }
    if (Array.isArray(rich.richText)) return rich.richText.map((t) => t.text).join('').trim()
    if (rich.result != null) return String(rich.result).trim()
    return ''
  }
}

/** 单元格 → 数字，空/文字/“待定”都返回 0。 */
function cellNum(cell: ExcelJS.Cell | undefined): number {
  if (!cell) return 0
  const v = cell.value as unknown
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const cleaned = v.replace(/[,\s，¥￥元]/g, '')
    const n = Number.parseFloat(cleaned)
    return Number.isFinite(n) ? n : 0
  }
  if (v && typeof v === 'object' && 'result' in (v as Record<string, unknown>)) {
    const r = (v as { result?: unknown }).result
    if (typeof r === 'number' && Number.isFinite(r)) return r
    if (typeof r === 'string') {
      const n = Number.parseFloat(r.replace(/[,\s，¥￥元]/g, ''))
      return Number.isFinite(n) ? n : 0
    }
  }
  return 0
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function shortHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return Math.abs(h).toString(36)
}

/* ------------------------------ 收入表 ------------------------------ */

interface IncomeParse {
  sales: SalesDay[]
  warnings: string[]
}

function parseIncome(ws: ExcelJS.Worksheet): IncomeParse {
  const warnings: string[] = []
  const head = ws.getRow(2)
  const c1 = cellText(head.getCell(1))
  const c15 = cellText(head.getCell(15))
  if (c1 !== '日期' || c15 !== '餐饮') {
    throw new Error(
      `收入表结构对不上：第 2 行第 1 列应为「日期」、第 15 列应为「餐饮」，实际是「${c1}」「${c15}」。` +
        `表格改过列位置就会这样，我不猜列，请把表头恢复或告诉我新结构。`
    )
  }

  const sales: SalesDay[] = []
  const now = Date.now()
  for (let r = 4; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const date = cellDate(row.getCell(1))
    if (!date) continue
    const inflow = {
      wechat: cellNum(row.getCell(2)),
      alipay: cellNum(row.getCell(3)),
      cash: cellNum(row.getCell(4))
    }
    const outflow = {
      wechat: cellNum(row.getCell(6)),
      alipay: cellNum(row.getCell(7)),
      cash: cellNum(row.getCell(8))
    }
    const balance = {
      wechat: cellNum(row.getCell(10)),
      alipay: cellNum(row.getCell(11)),
      cash: cellNum(row.getCell(12))
    }
    const dining = cellNum(row.getCell(15))
    const lodging = cellNum(row.getCell(16))
    const banquet = cellNum(row.getCell(17))

    // 全空行跳过（有些月份末尾留了空白日）
    const allZero =
      dining === 0 &&
      lodging === 0 &&
      banquet === 0 &&
      inflow.wechat === 0 &&
      inflow.alipay === 0 &&
      inflow.cash === 0 &&
      outflow.wechat === 0 &&
      outflow.alipay === 0 &&
      outflow.cash === 0 &&
      balance.wechat === 0 &&
      balance.alipay === 0 &&
      balance.cash === 0
    if (allZero) continue

    sales.push({
      id: `sale-${date}`,
      date,
      dining: round2(dining),
      lodging: round2(lodging),
      banquet: round2(banquet),
      discount: round2(cellNum(row.getCell(19))),
      hospitality: round2(cellNum(row.getCell(20))),
      feeOther: round2(cellNum(row.getCell(21))),
      inflow,
      outflow,
      balance,
      source: '导入',
      updatedAt: now
    })
  }
  if (sales.length === 0) warnings.push('收入表里没读到任何有数据的日期行。')
  return { sales, warnings }
}

/* ------------------------------ 支出表 ------------------------------ */

interface ExpenseParse {
  purchases: PurchaseItem[]
  openings: OpeningBalance[]
  warnings: string[]
}

function parseExpenseSheet(
  ws: ExcelJS.Worksheet,
  kind: PayKind,
  month: string,
  out: ExpenseParse
): void {
  const head = ws.getRow(2)
  const suppliers: { name: string; amountCol: number }[] = []
  let prevName = ''
  for (let c = 2; c <= head.cellCount; c++) {
    const cell = head.getCell(c)
    // 供货商名常跨两列合并，从属格会重复返回同一个名字，跳过
    if (cell.isMerged && cell.master && cell.master.address !== cell.address) continue
    const t = cellText(cell)
    if (!t || NOT_SUPPLIER.has(t)) {
      prevName = ''
      continue
    }
    // 兜底：没标合并但连着两格同名，也当同一家
    if (t === prevName) continue
    suppliers.push({ name: t, amountCol: c })
    prevName = t
  }
  if (suppliers.length === 0) {
    out.warnings.push(`「${ws.name}」第 2 行没认到供货商名，整张跳过。`)
    return
  }

  // 第 3 行：上月余欠
  const row3 = ws.getRow(3)
  const label3 = cellText(row3.getCell(1))
  if (label3.includes('余欠')) {
    for (const s of suppliers) {
      const v = cellNum(row3.getCell(s.amountCol))
      // 0 也建一条：表里写了 0 的也是真实一家（食厨、永刚、鹏达这类还没开始供货的），
      // 跳过就永远进不了档案页，以后也没地方挂电话、账期。
      out.openings.push({
        id: `open-${month}-${kind}-${s.name}`,
        month,
        kind,
        supplier: s.name,
        amount: round2(v)
      })
    }
  }

  const now = Date.now()
  for (let r = 4; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const date = cellDate(row.getCell(1))
    if (!date) continue
    for (const s of suppliers) {
      const amount = round2(cellNum(row.getCell(s.amountCol)))
      const settle = round2(cellNum(row.getCell(s.amountCol + 1)))
      if (amount === 0 && settle === 0) continue
      out.purchases.push({
        id: `pur-${date}-${kind}-${s.name}`,
        date,
        kind,
        supplier: s.name,
        amount,
        settle,
        source: '导入',
        updatedAt: now
      })
    }
  }
}

function parseExpense(wb: ExcelJS.Workbook): ExpenseParse {
  const out: ExpenseParse = { purchases: [], openings: [], warnings: [] }

  // 月份从第一个能认出的日期推断
  let month = ''
  const first = wb.worksheets.find((w) => EXPENSE_SHEETS.some((s) => s.name === w.name))
  if (first) {
    for (let r = 4; r <= Math.min(first.rowCount, 12); r++) {
      const d = cellDate(first.getRow(r).getCell(1))
      if (d) {
        month = d.slice(0, 7)
        break
      }
    }
  }
  if (!month) month = new Date().toISOString().slice(0, 7)

  for (const cfg of EXPENSE_SHEETS) {
    const ws = wb.getWorksheet(cfg.name)
    if (!ws) {
      out.warnings.push(`支出表里没有「${cfg.name}」这张 sheet，跳过。`)
      continue
    }
    parseExpenseSheet(ws, cfg.kind, month, out)
  }

  const skipped = wb.worksheets
    .map((w) => w.name)
    .filter((n) => !EXPENSE_SHEETS.some((s) => s.name === n) && n !== '贷款记录')
  if (skipped.length) out.warnings.push(`这些 sheet 结构不认识，未导入：${skipped.join('、')}`)
  if (wb.getWorksheet('贷款记录')) {
    out.warnings.push('「贷款记录」暂未入库（借款/还款不属于进货，M2 单独做），本轮跳过。')
  }
  return out
}

/* ------------------------------ 报价表 ------------------------------ */

interface QuoteParse {
  quotes: QuoteItem[]
  warnings: string[]
}

function parseQuotes(wb: ExcelJS.Workbook): QuoteParse {
  const warnings: string[] = []
  let ws = wb.getWorksheet('1-比价明细')
  if (!ws) ws = wb.worksheets[0]

  let headerRow = 0
  for (let r = 1; r <= Math.min(ws.rowCount, 10); r++) {
    if (cellText(ws.getRow(r).getCell(1)) === '品项名称') {
      headerRow = r
      break
    }
  }
  if (!headerRow) {
    throw new Error(
      '比价明细里找不到表头行（第 1 列应为「品项名称」）。请确认导入的是《同类产品价格对比》这份文件。'
    )
  }

  const quotes: QuoteItem[] = []
  const now = Date.now()
  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const product = cellText(row.getCell(1))
    if (!product || product === '品项名称') continue
    const spec = cellText(row.getCell(2))
    const rawPrice = cellText(row.getCell(3))
    const unit = cellText(row.getCell(4))
    const priceText = cellText(row.getCell(5))
    const category = cellText(row.getCell(6))

    let price: number | null = null
    if (priceText && priceText !== '待定') {
      const n = Number.parseFloat(priceText.replace(/[,\s，¥￥元]/g, ''))
      price = Number.isFinite(n) ? n : null
    }

    quotes.push({
      id: `q-${shortHash(`${category}|${product}|${spec}`)}`,
      product,
      spec,
      rawPrice,
      price: price === null ? null : round2(price),
      unit,
      category,
      updatedAt: now
    })
  }
  if (quotes.length === 0) warnings.push('比价明细里没读到品项。')
  return { quotes, warnings }
}

/* ------------------------------ 合并入库 ------------------------------ */

function upsertById<T extends { id: string }>(target: T[], incoming: T[]): void {
  const idx = new Map<string, number>()
  target.forEach((x, i) => idx.set(x.id, i))
  for (const item of incoming) {
    const i = idx.get(item.id)
    if (i === undefined) {
      target.push(item)
      idx.set(item.id, target.length - 1)
    } else {
      target[i] = item
    }
  }
}

async function applyPatch(patch: Partial<LedgerData>): Promise<void> {
  const data = await readLedger()
  if (patch.sales) upsertById(data.sales, patch.sales)
  if (patch.purchases) upsertById(data.purchases, patch.purchases)
  if (patch.openings) upsertById(data.openings, patch.openings)
  if (patch.quotes) upsertById(data.quotes, patch.quotes)
  if (patch.recipes) upsertById(data.recipes, patch.recipes)
  await writeLedger(data)
}

async function runImport(kind: ImportKind, filePath: string): Promise<ImportReport> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(filePath)
  const report: ImportReport = {
    kind,
    file: basename(filePath),
    sales: 0,
    purchases: 0,
    openings: 0,
    quotes: 0,
    warnings: []
  }

  if (kind === 'income') {
    const ws = wb.getWorksheet('Sheet1') ?? wb.worksheets[0]
    const r = parseIncome(ws)
    report.sales = r.sales.length
    report.warnings.push(...r.warnings)
    await applyPatch({ sales: r.sales })
    // 记住这个文件，以后录入台保存时直接同步回这张表
    await saveWritebackConfig({ incomeFile: filePath })
  } else if (kind === 'expense') {
    const r = parseExpense(wb)
    report.purchases = r.purchases.length
    report.openings = r.openings.length
    report.warnings.push(...r.warnings)
    await applyPatch({ purchases: r.purchases, openings: r.openings })
  } else {
    const r = parseQuotes(wb)
    report.quotes = r.quotes.length
    report.warnings.push(...r.warnings)
    await applyPatch({ quotes: r.quotes })
  }

  void logInfo(
    'ledger',
    `import ${kind} file=${report.file} sales=${report.sales} purchases=${report.purchases} openings=${report.openings} quotes=${report.quotes}`
  )
  return report
}

const TITLES: Record<ImportKind, string> = {
  income: '选择收入账户统计表',
  expense: '选择支出统计表',
  quotes: '选择同类产品价格对比表'
}

/* ------------------- 导入防线：先看差异，再落库（3.1-M4c） ------------------- */

export interface ImportDiff {
  key: string
  label: string
  field: string
  /** 软件里的现值，空字符串=软件里还没有这天/这家 */
  old: string
  next: string
  kind: 'add' | 'change'
}

export interface ImportPreview {
  ok: boolean
  kind?: ImportKind
  file?: string
  /** 确认时拿它换回这份解析结果 */
  token?: string
  total?: number
  addCount?: number
  changeCount?: number
  diffs?: ImportDiff[]
  warnings?: string[]
  error?: string
}

/**
 * 预览阶段解析出来的东西先压在这里，确认时按 token 取。
 * 关键：确认写进库的，就是刚才给人看的那一份，不会二次解析、不会中途变数。
 */
const pendingImports = new Map<
  string,
  {
    kind: ImportKind
    filePath: string
    patch: Partial<Awaited<ReturnType<typeof readLedger>>>
    report: ImportReport
    at: number
  }
>()

const TOKEN_TTL = 10 * 60 * 1000

function n2(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2)
}

function diffIncome(next: SalesDay[], cur: SalesDay[]): ImportDiff[] {
  const old = new Map(cur.map((s) => [s.date, s]))
  const rev = (s: SalesDay): number => (s.dining ?? 0) + (s.lodging ?? 0) + (s.banquet ?? 0)
  const bal = (s: SalesDay): number =>
    (s.balance?.wechat ?? 0) + (s.balance?.alipay ?? 0) + (s.balance?.cash ?? 0)
  const out: ImportDiff[] = []
  for (const n of next) {
    const o = old.get(n.date)
    const base: SalesDay | null = o ?? null
    const pairs: Array<[string, number, number]> = [
      ['营收', base ? rev(base) : 0, rev(n)],
      ['优惠', base ? base.discount ?? 0 : 0, n.discount ?? 0],
      ['招待', base ? base.hospitality ?? 0 : 0, n.hospitality ?? 0],
      ['余额合计', base ? bal(base) : 0, bal(n)]
    ]
    for (const [field, a, b] of pairs) {
      if (Math.abs(a - b) <= 0.005) continue
      out.push({
        key: n.date,
        label: n.date.slice(5),
        field,
        old: base ? n2(a) : '',
        next: n2(b),
        kind: base ? 'change' : 'add'
      })
    }
  }
  return out
}

function diffExpense(
  next: { purchases: PurchaseItem[]; openings: OpeningBalance[] },
  cur: { purchases: PurchaseItem[]; openings: OpeningBalance[] }
): { diffs: ImportDiff[]; onlyInApp: string[] } {
  const agg = (list: PurchaseItem[]): Map<string, { amount: number; settle: number }> => {
    const m = new Map<string, { amount: number; settle: number }>()
    for (const p of list) {
      const t = m.get(p.supplier) ?? { amount: 0, settle: 0 }
      t.amount += p.amount ?? 0
      t.settle += p.settle ?? 0
      m.set(p.supplier, t)
    }
    return m
  }
  const a = agg(cur.purchases)
  const b = agg(next.purchases)
  const out: ImportDiff[] = []
  const onlyInApp: string[] = []
  const names = new Set<string>([...a.keys(), ...b.keys()])
  for (const name of names) {
    // 表里没有这家 → 导入不会写它，不能摆成「要清成 0」，那会骗人
    if (!b.has(name)) {
      if (a.has(name)) onlyInApp.push(name)
      continue
    }
    const o = a.get(name) ?? { amount: 0, settle: 0 }
    const n = b.get(name) ?? { amount: 0, settle: 0 }
    const exists = a.has(name)
    for (const [field, x, y] of [
      ['进货', o.amount, n.amount],
      ['结算', o.settle, n.settle]
    ] as Array<[string, number, number]>) {
      if (Math.abs(x - y) <= 0.005) continue
      out.push({
        key: name,
        label: name,
        field,
        old: exists ? n2(x) : '',
        next: n2(y),
        kind: exists ? 'change' : 'add'
      })
    }
  }
  // 上月余欠单独比一遍：它是档案页的期初，这数不进预览，等于让人闭着眼按确认
  const aggOpen = (list: OpeningBalance[]): Map<string, number> => {
    const m = new Map<string, number>()
    for (const o of list) m.set(o.supplier, (m.get(o.supplier) ?? 0) + (o.amount ?? 0))
    return m
  }
  const oa = aggOpen(cur.openings)
  const ob = aggOpen(next.openings)
  for (const name of new Set<string>([...oa.keys(), ...ob.keys()])) {
    const x = oa.get(name) ?? 0
    const y = ob.get(name) ?? 0
    if (Math.abs(x - y) <= 0.005) continue
    out.push({
      key: name,
      label: name,
      field: '上月余欠',
      old: oa.has(name) ? n2(x) : '',
      next: n2(y),
      kind: oa.has(name) ? 'change' : 'add'
    })
  }
  return { diffs: out, onlyInApp }
}

/** 第 1 步：选文件 → 解析 → 只比不写 */
async function previewImport(kind: ImportKind, filePath: string): Promise<ImportPreview> {
  try {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(filePath)
    const data = await readLedger()
    const report: ImportReport = {
      kind,
      file: basename(filePath),
      sales: 0,
      purchases: 0,
      openings: 0,
      quotes: 0,
      warnings: []
    }

    let patch: Partial<Awaited<ReturnType<typeof readLedger>>> = {}
    let diffs: ImportDiff[] = []
    let total = 0

    if (kind === 'income') {
      const ws = wb.getWorksheet('Sheet1') ?? wb.worksheets[0]
      const r = parseIncome(ws)
      report.sales = r.sales.length
      report.warnings.push(...r.warnings)
      patch = { sales: r.sales }
      diffs = diffIncome(r.sales, data.sales)
      total = r.sales.length
    } else if (kind === 'expense') {
      const r = parseExpense(wb)
      report.purchases = r.purchases.length
      report.openings = r.openings.length
      report.warnings.push(...r.warnings)
      patch = { purchases: r.purchases, openings: r.openings }
      const ex = diffExpense(r, data)
      diffs = ex.diffs
      if (ex.onlyInApp.length > 0) {
        report.warnings.push(
          `这 ${ex.onlyInApp.length} 个供货商只在软件里有、表里没有，导入不会动它们：${ex.onlyInApp
            .slice(0, 6)
            .join('、')}${ex.onlyInApp.length > 6 ? ' 等' : ''}`
        )
      }
      total = r.purchases.length + r.openings.length
    } else {
      const r = parseQuotes(wb)
      report.quotes = r.quotes.length
      report.warnings.push(...r.warnings)
      patch = { quotes: r.quotes }
      total = r.quotes.length
    }

    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    // 清掉过期的，别让内存里堆着半天的解析结果
    for (const [k, v] of pendingImports) {
      if (Date.now() - v.at > TOKEN_TTL) pendingImports.delete(k)
    }
    pendingImports.set(token, { kind, filePath, patch, report, at: Date.now() })

    return {
      ok: true,
      kind,
      file: report.file,
      token,
      total,
      addCount: diffs.filter((d) => d.kind === 'add').length,
      changeCount: diffs.filter((d) => d.kind === 'change').length,
      diffs,
      warnings: report.warnings
    }
  } catch (err) {
    void reportError('ledger-import-preview', err)
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      error: /EBUSY|EPERM|EACCES/i.test(msg) ? '这张表正被 WPS / Excel 打开，先关掉再导' : msg
    }
  }
}

/** 第 2 步：按 token 落库，写的就是刚才给人看的那份 */
async function commitImport(token: string): Promise<ImportReport | { error: string }> {
  const hit = pendingImports.get(token)
  if (!hit) return { error: '这次预览已经过期了，重新选一次文件' }
  if (Date.now() - hit.at > TOKEN_TTL) {
    pendingImports.delete(token)
    return { error: '这次预览超过 10 分钟了，重新选一次文件' }
  }
  pendingImports.delete(token)
  await applyPatch(hit.patch)
  if (hit.kind === 'income') await saveWritebackConfig({ incomeFile: hit.filePath })
  void logInfo(
    'ledger',
    `import-confirm ${hit.kind} file=${hit.report.file} sales=${hit.report.sales} purchases=${hit.report.purchases} openings=${hit.report.openings} quotes=${hit.report.quotes}`
  )
  return hit.report
}

/** 选 Excel：当前项目绑了文件夹就从那儿起，省得每次翻盘 */
async function pickExcelFile(title: string): Promise<string | null> {
  const projFolder = await getActiveProjectFolder()
  const res = await dialog.showOpenDialog({
    title,
    defaultPath: projFolder || undefined,
    properties: ['openFile'],
    filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
  })
  if (res.canceled || res.filePaths.length === 0) return null
  return res.filePaths[0]
}

export function registerLedgerImportIpc(): void {
  ipcMain.handle(
    'ledger:import',
    async (_e, kind: ImportKind): Promise<ImportReport | { canceled: true }> => {
      const file = await pickExcelFile(TITLES[kind] ?? '选择 Excel 文件')
      if (!file) return { canceled: true }
      return runImport(kind, file)
    }
  )

  ipcMain.handle(
    'ledger:import:preview',
    async (_e, kind: ImportKind): Promise<ImportPreview | { canceled: true }> => {
      const file = await pickExcelFile(TITLES[kind] ?? '选择 Excel 文件')
      if (!file) return { canceled: true }
      return previewImport(kind, file)
    }
  )

  ipcMain.handle(
    'ledger:import:commit',
    async (_e, token: string): Promise<ImportReport | { error: string }> => commitImport(token)
  )
}