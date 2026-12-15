import { ipcMain, dialog } from 'electron'
import ExcelJS from 'exceljs'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDbDir } from './paths'
import { getActiveProjectFolder } from './db.service'
import { logInfo, reportError } from './logger.service'

/**
 * 整本工作簿导入（3.1-M13）：把这套模板导出去、改完再导回来。
 *
 * 跟 ledger-import 是两套东西，别混：
 * - ledger-import 认的是嘴哥原来那三份表（收入表横排、支出表每家一列、比价明细）
 * - 这里认的是本工作台自己导出的 12 张 sheet（首行表头、一行一条）
 *
 * 规矩：
 * - 每张 sheet 先对首行表头，对不上就整张跳过并说明，绝不猜列
 * - 动手前把要改的 json 复制成 .bak-时间戳
 * - 合并按业务键覆盖，同一个文件重复导不会翻倍
 */

type Row = Record<string, unknown>

const PAY_KINDS = ['食材', '酒水', '餐具', '消耗', '工资'] as const
const SALARY_MODES = ['月薪制', '日薪制', '固定月薪'] as const

/* ------------------------------ 单元格工具 ------------------------------ */

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function cellText(cell: ExcelJS.Cell | undefined): string {
  if (!cell) return ''
  try {
    return (cell.text ?? '').trim()
  } catch {
    const v = cell.value as unknown
    if (v == null) return ''
    if (typeof v === 'string') return v.trim()
    if (typeof v === 'number') return String(v)
    return ''
  }
}

function cellNum(cell: ExcelJS.Cell | undefined): number {
  if (!cell) return 0
  const v = cell.value as unknown
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const n = Number.parseFloat(v.replace(/[,\s，¥￥元]/g, ''))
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

function cellDate(cell: ExcelJS.Cell | undefined): string | null {
  if (!cell) return null
  const v = cell.value as unknown
  const fmt = (d: Date): string =>
    `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
  if (v instanceof Date) return fmt(v)
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    return fmt(new Date(Math.round((v - 25569) * 86400 * 1000)))
  }
  const t = cell.text?.trim() ?? ''
  const m = t.match(/(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})/)
  if (m) return `${m[1]}-${pad2(Number(m[2]))}-${pad2(Number(m[3]))}`
  return null
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function shortHash(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return Math.abs(h).toString(36)
}

/** 首行表头 → 列号（1 起）。同名取最左一列 */
function headerMap(ws: ExcelJS.Worksheet): Map<string, number> {
  const map = new Map<string, number>()
  const head = ws.getRow(1)
  for (let c = 1; c <= head.cellCount; c++) {
    const t = cellText(head.getCell(c))
    if (t && !map.has(t)) map.set(t, c)
  }
  return map
}

function mustHave(ws: ExcelJS.Worksheet, cols: string[]): Map<string, number> {
  const map = headerMap(ws)
  const missing = cols.filter((c) => !map.has(c))
  if (missing.length) {
    throw new Error(
      `「${ws.name}」首行缺列：${missing.join('、')}。这张表结构跟导出模板不一样，我按名字认列，对不上就不猜。`
    )
  }
  return map
}

/* ------------------------------ 结果类型 ------------------------------ */

export interface SheetPlan {
  sheet: string
  target: string
  add: number
  update: number
  skip: number
  warnings: string[]
}

export interface WorkbookImportResult {
  ok: boolean
  canceled?: boolean
  file?: string
  plans: SheetPlan[]
  totalAdd: number
  totalUpdate: number
  warnings: string[]
  error?: string
}

/* ------------------------------ 读现有数据 ------------------------------ */

interface LedgerFile {
  sales: Row[]
  purchases: Row[]
  openings: Row[]
  quotes: Row[]
  recipes: Row[]
  loans: Row[]
}
interface QuoteFile {
  items: Row[]
  pinned: Record<string, string>
  updatedAt: number
}
interface DishFile {
  items: Row[]
  updatedAt: number
}
interface StockFile {
  items: Row[]
  counts: Row[]
  updatedAt: number
}
interface SalesFile {
  days: Row[]
  updatedAt: number
}
interface SalaryFile {
  params: Row
  employees: Row[]
  updatedAt: number
}

async function readJson<T>(name: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(join(resolveDbDir(), name), 'utf-8')
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

async function writeJson(name: string, data: unknown): Promise<void> {
  await fs.writeFile(join(resolveDbDir(), name), JSON.stringify(data, null, 2), 'utf-8')
}

/** 动手前把要改的文件各留一份 .bak-时间戳 */
async function backupFiles(names: string[]): Promise<void> {
  const now = new Date()
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(
    now.getHours()
  )}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
  for (const n of names) {
    const src = join(resolveDbDir(), n)
    if (!existsSync(src)) continue
    try {
      await fs.copyFile(src, `${src}.bak-import-${stamp}`)
    } catch {
      // 备份失败不阻断，但要在日志里留痕
      void logInfo('workbook-import', `备份 ${n} 失败`)
    }
  }
}

/* ------------------------------ 各表解析 ------------------------------ */

interface Parsed {
  ledger: Partial<LedgerFile>
  quoteItems: Row[]
  dishItems: Row[]
  stockItems: Row[]
  stockCounts: Row[]
  salesDays: Row[]
  employees: Row[]
  plans: SheetPlan[]
  warnings: string[]
}

function emptyParsed(): Parsed {
  return {
    ledger: {},
    quoteItems: [],
    dishItems: [],
    stockItems: [],
    stockCounts: [],
    salesDays: [],
    employees: [],
    plans: [],
    warnings: []
  }
}

/** 收入日报 */
function parseIncomeSheet(ws: ExcelJS.Worksheet, out: Parsed): void {
  const plan: SheetPlan = { sheet: ws.name, target: '账本·每日营业收入与资金', add: 0, update: 0, skip: 0, warnings: [] }
  let map: Map<string, number>
  try {
    map = mustHave(ws, ['日期', '餐饮', '住宿', '宴会'])
  } catch (e) {
    plan.warnings.push(e instanceof Error ? e.message : String(e))
    out.plans.push(plan)
    return
  }
  const col = (n: string): number => map.get(n) ?? 0
  const get = (row: ExcelJS.Row, n: string): ExcelJS.Cell | undefined => {
    const c = col(n)
    return c ? row.getCell(c) : undefined
  }

  const sales: Row[] = []
  const now = Date.now()
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const date = cellDate(get(row, '日期'))
    if (!date) {
      plan.skip++
      continue
    }
    sales.push({
      id: `sale-${date}`,
      date,
      dining: round2(cellNum(get(row, '餐饮'))),
      lodging: round2(cellNum(get(row, '住宿'))),
      banquet: round2(cellNum(get(row, '宴会'))),
      discount: round2(cellNum(get(row, '优惠抹零'))),
      hospitality: round2(cellNum(get(row, '招待'))),
      feeOther: round2(cellNum(get(row, '其他费用'))),
      inflow: {
        wechat: round2(cellNum(get(row, '进账-微信'))),
        alipay: round2(cellNum(get(row, '进账-支付宝'))),
        cash: round2(cellNum(get(row, '进账-现金')))
      },
      outflow: {
        wechat: round2(cellNum(get(row, '出账-微信'))),
        alipay: round2(cellNum(get(row, '出账-支付宝'))),
        cash: round2(cellNum(get(row, '出账-现金')))
      },
      balance: {
        wechat: round2(cellNum(get(row, '余额-微信'))),
        alipay: round2(cellNum(get(row, '余额-支付宝'))),
        cash: round2(cellNum(get(row, '余额-现金')))
      },
      note: cellText(get(row, '备注')) || undefined,
      source: '导入',
      updatedAt: now
    })
  }
  out.ledger.sales = sales
  plan.add = sales.length
  out.plans.push(plan)
  void out
}

/** 支出明细 */
function parsePurchaseSheet(ws: ExcelJS.Worksheet, out: Parsed): void {
  const plan: SheetPlan = { sheet: ws.name, target: '账本·进货与费用', add: 0, update: 0, skip: 0, warnings: [] }
  let map: Map<string, number>
  try {
    map = mustHave(ws, ['日期', '类型', '供货商', '金额'])
  } catch (e) {
    plan.warnings.push(e instanceof Error ? e.message : String(e))
    out.plans.push(plan)
    return
  }
  const col = (n: string): number => map.get(n) ?? 0
  const get = (row: ExcelJS.Row, n: string): ExcelJS.Cell | undefined => {
    const c = col(n)
    return c ? row.getCell(c) : undefined
  }
  const kinds = new Set<string>()
  const purchases: Row[] = []
  const now = Date.now()
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const date = cellDate(get(row, '日期'))
    const kind = cellText(get(row, '类型'))
    const supplier = cellText(get(row, '供货商'))
    if (!date || !supplier) {
      plan.skip++
      continue
    }
    if (!PAY_KINDS.includes(kind as (typeof PAY_KINDS)[number])) {
      kinds.add(kind || '(空)')
      plan.skip++
      continue
    }
    purchases.push({
      id: `pur-${date}-${kind}-${supplier}`,
      date,
      kind,
      supplier,
      amount: round2(cellNum(get(row, '金额'))),
      settle: round2(cellNum(get(row, '结算'))),
      product: cellText(get(row, '商品')) || undefined,
      subKind: cellText(get(row, '小类')) || undefined,
      note: cellText(get(row, '备注')) || undefined,
      source: '导入',
      updatedAt: now
    })
  }
  if (kinds.size) {
    plan.warnings.push(
      `这些「类型」不认识，已跳过：${[...kinds].join('、')}。只有 ${PAY_KINDS.join(' / ')} 能入库。`
    )
  }
  out.ledger.purchases = purchases
  plan.add = purchases.length
  out.plans.push(plan)
}

/** 上月余欠 */
function parseOpeningSheet(ws: ExcelJS.Worksheet, out: Parsed): void {
  const plan: SheetPlan = { sheet: ws.name, target: '账本·上月余欠', add: 0, update: 0, skip: 0, warnings: [] }
  let map: Map<string, number>
  try {
    map = mustHave(ws, ['月份', '类型', '供货商', '金额'])
  } catch (e) {
    plan.warnings.push(e instanceof Error ? e.message : String(e))
    out.plans.push(plan)
    return
  }
  const col = (n: string): number => map.get(n) ?? 0
  const openings: Row[] = []
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const month = cellText(row.getCell(col('月份')))
    const kind = cellText(row.getCell(col('类型')))
    const supplier = cellText(row.getCell(col('供货商')))
    if (!month || !supplier) {
      plan.skip++
      continue
    }
    if (!PAY_KINDS.includes(kind as (typeof PAY_KINDS)[number])) {
      plan.skip++
      continue
    }
    openings.push({
      id: `open-${month}-${kind}-${supplier}`,
      month,
      kind,
      supplier,
      amount: round2(cellNum(row.getCell(col('金额'))))
    })
  }
  out.ledger.openings = openings
  plan.add = openings.length
  out.plans.push(plan)
}

/** 报价：按「来源」分流回两个库 */
function parseQuoteSheet(ws: ExcelJS.Worksheet, out: Parsed): void {
  const plan: SheetPlan = {
    sheet: ws.name,
    target: '食材报价表 + 账本·比价明细',
    add: 0,
    update: 0,
    skip: 0,
    warnings: []
  }
  let map: Map<string, number>
  try {
    map = mustHave(ws, ['品名', '价格'])
  } catch (e) {
    plan.warnings.push(e instanceof Error ? e.message : String(e))
    out.plans.push(plan)
    return
  }
  const col = (n: string): number => map.get(n) ?? 0
  const legacy: Row[] = []
  const now = Date.now()
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const name = cellText(row.getCell(col('品名')))
    if (!name) {
      plan.skip++
      continue
    }
    const source = cellText(map.has('来源') ? row.getCell(col('来源')) : undefined)
    const supplier = cellText(map.has('供货商') ? row.getCell(col('供货商')) : undefined)
    const category = cellText(map.has('分类') ? row.getCell(col('分类')) : undefined)
    const price = round2(cellNum(row.getCell(col('价格'))))

    const isQuoteLib = source === '食材报价表' || (!source && !!supplier)
    const isLegacy = source === '支出表导入' || (!source && !supplier && !!category)

    if (isQuoteLib) {
      if (!supplier) {
        plan.warnings.push(`第 ${r} 行「${name}」没有供货商，报价库要按供货商比价，跳过。`)
        plan.skip++
        continue
      }
      if (!(price > 0)) {
        plan.skip++
        continue
      }
      const unit = cellText(map.has('单位') ? row.getCell(col('单位')) : undefined)
      const date = cellDate(map.has('报价日') ? row.getCell(col('报价日')) : undefined) ?? ''
      out.quoteItems.push({
        id: `quo-imp-${shortHash(`${name}|${unit}|${supplier}|${date}`)}`,
        name,
        unit,
        spec: cellText(map.has('规格') ? row.getCell(col('规格')) : undefined),
        supplier,
        price,
        date,
        freight: cellText(map.has('含运费') ? row.getCell(col('含运费')) : undefined) === '是',
        note: cellText(map.has('备注') ? row.getCell(col('备注')) : undefined),
        updatedAt: now
      })
      plan.add++
    } else if (isLegacy) {
      legacy.push({
        id: `q-${shortHash(`${category}|${name}|${cellText(map.has('规格') ? row.getCell(col('规格')) : undefined)}`)}`,
        product: name,
        spec: cellText(map.has('规格') ? row.getCell(col('规格')) : undefined),
        rawPrice: cellText(map.has('原始价') ? row.getCell(col('原始价')) : undefined),
        price: price > 0 ? price : null,
        unit: cellText(map.has('单位') ? row.getCell(col('单位')) : undefined),
        category,
        updatedAt: now
      })
      plan.add++
    } else {
      plan.warnings.push(`第 ${r} 行「${name}」分不清是报价库还是比价明细，跳过。`)
      plan.skip++
    }
  }
  if (legacy.length) out.ledger.quotes = legacy
  out.plans.push(plan)
}

/** 库存品档 */
function parseStockItemSheet(ws: ExcelJS.Worksheet, out: Parsed): void {
  const plan: SheetPlan = { sheet: ws.name, target: '库存·品档与安全线', add: 0, update: 0, skip: 0, warnings: [] }
  let map: Map<string, number>
  try {
    map = mustHave(ws, ['品名', '单位'])
  } catch (e) {
    plan.warnings.push(e instanceof Error ? e.message : String(e))
    out.plans.push(plan)
    return
  }
  const col = (n: string): number => map.get(n) ?? 0
  const now = Date.now()
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const product = cellText(row.getCell(col('品名')))
    if (!product) {
      plan.skip++
      continue
    }
    const unit = cellText(row.getCell(col('单位')))
    const safetyQty = round2(
      cellNum(map.has('安全库存') ? row.getCell(col('安全库存')) : undefined)
    )
    out.stockItems.push({ product, unit, safetyQty: Math.max(0, safetyQty), updatedAt: now })
    plan.add++
  }
  out.plans.push(plan)
}

/** 盘点单：同一天多行合成一张 */
function parseStockCountSheet(ws: ExcelJS.Worksheet, out: Parsed): void {
  const plan: SheetPlan = { sheet: ws.name, target: '库存·盘点单', add: 0, update: 0, skip: 0, warnings: [] }
  let map: Map<string, number>
  try {
    map = mustHave(ws, ['盘点日', '品名', '数量'])
  } catch (e) {
    plan.warnings.push(e instanceof Error ? e.message : String(e))
    out.plans.push(plan)
    return
  }
  const col = (n: string): number => map.get(n) ?? 0
  const byDate = new Map<string, { lines: Row[]; note: string }>()
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const date = cellDate(row.getCell(col('盘点日')))
    const product = cellText(row.getCell(col('品名')))
    if (!date || !product) {
      plan.skip++
      continue
    }
    const bucket = byDate.get(date) ?? { lines: [], note: '' }
    bucket.lines.push({
      product,
      unit: cellText(map.has('单位') ? row.getCell(col('单位')) : undefined),
      qty: Math.max(0, round2(cellNum(row.getCell(col('数量')))))
    })
    if (!bucket.note && map.has('盘点单备注')) {
      bucket.note = cellText(row.getCell(col('盘点单备注')))
    }
    byDate.set(date, bucket)
  }
  const now = Date.now()
  for (const [date, b] of byDate) {
    if (b.lines.length === 0) continue
    out.stockCounts.push({
      id: `count-${date}`,
      date,
      lines: b.lines,
      note: b.note,
      updatedAt: now
    })
    plan.add++
  }
  out.plans.push(plan)
}

/** 菜品 + 菜品用料（两张表要一起看） */
function parseDishSheets(wb: ExcelJS.Workbook, out: Parsed): void {
  const ws = wb.getWorksheet('菜品')
  if (!ws) return
  const plan: SheetPlan = { sheet: '菜品', target: '菜单/菜品库', add: 0, update: 0, skip: 0, warnings: [] }
  let map: Map<string, number>
  try {
    map = mustHave(ws, ['菜名', '售价'])
  } catch (e) {
    plan.warnings.push(e instanceof Error ? e.message : String(e))
    out.plans.push(plan)
    return
  }
  const col = (n: string): number => map.get(n) ?? 0

  // 先把用料表读成 菜名 → 主料行
  const linesByDish = new Map<string, Row[]>()
  const wsLine = wb.getWorksheet('菜品用料')
  const linePlan: SheetPlan = {
    sheet: '菜品用料',
    target: '菜单/菜品库·主料',
    add: 0,
    update: 0,
    skip: 0,
    warnings: []
  }
  if (wsLine) {
    try {
      const lmap = mustHave(wsLine, ['菜名', '用料', '用量'])
      const lc = (n: string): number => lmap.get(n) ?? 0
      for (let r = 2; r <= wsLine.rowCount; r++) {
        const row = wsLine.getRow(r)
        const dishName = cellText(row.getCell(lc('菜名')))
        const product = cellText(row.getCell(lc('用料')))
        if (!dishName || !product) {
          linePlan.skip++
          continue
        }
        const arr = linesByDish.get(dishName) ?? []
        arr.push({
          product,
          unit: cellText(lmap.has('单位') ? row.getCell(lc('单位')) : undefined),
          qty: round2(cellNum(row.getCell(lc('用量'))))
        })
        linesByDish.set(dishName, arr)
        linePlan.add++
      }
    } catch (e) {
      linePlan.warnings.push(e instanceof Error ? e.message : String(e))
    }
  } else {
    linePlan.warnings.push('工作簿里没有「菜品用料」sheet，菜品只会有辅料/调料/燃料金额，主料为空。')
  }

  const now = Date.now()
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const name = cellText(row.getCell(col('菜名')))
    if (!name) {
      plan.skip++
      continue
    }
    out.dishItems.push({
      id: `dish-${shortHash(name)}`,
      name,
      category: cellText(map.has('分类') ? row.getCell(col('分类')) : undefined),
      price: round2(cellNum(row.getCell(col('售价')))),
      auxCost: round2(cellNum(map.has('辅料成本') ? row.getCell(col('辅料成本')) : undefined)),
      seasoningCost: round2(
        cellNum(map.has('调料成本') ? row.getCell(col('调料成本')) : undefined)
      ),
      fuelCost: round2(cellNum(map.has('燃料成本') ? row.getCell(col('燃料成本')) : undefined)),
      lines: linesByDish.get(name) ?? [],
      note: cellText(map.has('备注') ? row.getCell(col('备注')) : undefined),
      updatedAt: now
    })
    plan.add++
  }
  out.plans.push(plan)
  out.plans.push(linePlan)
}

/** 销售日报：按日期聚合成一天的账 */
function parseSalesSheet(ws: ExcelJS.Worksheet, out: Parsed): void {
  const plan: SheetPlan = { sheet: ws.name, target: '销售看板·每日菜品明细', add: 0, update: 0, skip: 0, warnings: [] }
  let map: Map<string, number>
  try {
    map = mustHave(ws, ['日期', '菜品', '份数'])
  } catch (e) {
    plan.warnings.push(e instanceof Error ? e.message : String(e))
    out.plans.push(plan)
    return
  }
  const col = (n: string): number => map.get(n) ?? 0
  const byDate = new Map<string, Row[]>()
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const date = cellDate(row.getCell(col('日期')))
    const name = cellText(row.getCell(col('菜品')))
    if (!date || !name) {
      plan.skip++
      continue
    }
    const arr = byDate.get(date) ?? []
    arr.push({
      name,
      qty: round2(cellNum(row.getCell(col('份数')))),
      orderedQty: round2(cellNum(map.has('点菜') ? row.getCell(col('点菜')) : undefined)),
      refundQty: round2(cellNum(map.has('退菜') ? row.getCell(col('退菜')) : undefined)),
      giftQty: round2(cellNum(map.has('赠菜') ? row.getCell(col('赠菜')) : undefined)),
      amount: round2(cellNum(map.has('金额') ? row.getCell(col('金额')) : undefined)),
      income: round2(cellNum(map.has('实收') ? row.getCell(col('实收')) : undefined)),
      discount: round2(cellNum(map.has('让利') ? row.getCell(col('让利')) : undefined)),
      nonFood: cellText(map.has('非菜品') ? row.getCell(col('非菜品')) : undefined) === '是'
    })
    byDate.set(date, arr)
  }
  const now = Date.now()
  for (const [date, lines] of byDate) {
    const n = (k: string): number => round2(lines.reduce((s, l) => s + Number(l[k] ?? 0), 0))
    const foodQty = round2(
      lines.filter((l) => !l.nonFood).reduce((s, l) => s + Number(l.qty ?? 0), 0)
    )
    out.salesDays.push({
      date,
      lines,
      totalQty: n('qty'),
      foodQty,
      totalAmount: n('amount'),
      totalIncome: n('income'),
      refundQty: n('refundQty'),
      giftQty: n('giftQty'),
      source: '工作簿导入',
      importedAt: now
    })
    plan.add++
  }
  out.plans.push(plan)
}

/** 员工与工资 */
function parseSalarySheet(ws: ExcelJS.Worksheet, out: Parsed): void {
  const plan: SheetPlan = { sheet: ws.name, target: '薪酬·员工与月度', add: 0, update: 0, skip: 0, warnings: [] }
  let map: Map<string, number>
  try {
    map = mustHave(ws, ['姓名'])
  } catch (e) {
    plan.warnings.push(e instanceof Error ? e.message : String(e))
    out.plans.push(plan)
    return
  }
  const col = (n: string): number => map.get(n) ?? 0
  const now = Date.now()
  const badModes = new Set<string>()
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const name = cellText(row.getCell(col('姓名')))
    if (!name) {
      plan.skip++
      continue
    }
    const rawMode = cellText(map.has('计薪方式') ? row.getCell(col('计薪方式')) : undefined)
    let mode = rawMode
    if (!SALARY_MODES.includes(mode as (typeof SALARY_MODES)[number])) {
      if (rawMode) badModes.add(rawMode)
      mode = '月薪制'
    }
    const months: (number | null)[] = []
    for (let m = 1; m <= 12; m++) {
      const key = `${m}月出勤`
      if (!map.has(key)) {
        months.push(null)
        continue
      }
      const cell = row.getCell(col(key))
      const txt = cellText(cell)
      months.push(txt === '' ? null : round2(cellNum(cell)))
    }
    const rawStatus = cellText(map.has('状态') ? row.getCell(col('状态')) : undefined)
    out.employees.push({
      id: `emp-${shortHash(name)}`,
      name,
      dept: cellText(map.has('部门') ? row.getCell(col('部门')) : undefined),
      post: cellText(map.has('岗位') ? row.getCell(col('岗位')) : undefined),
      mode,
      base: round2(cellNum(map.has('底薪') ? row.getCell(col('底薪')) : undefined)),
      dayRate: round2(cellNum(map.has('日薪') ? row.getCell(col('日薪')) : undefined)),
      status: rawStatus === '已离职' ? '已离职' : '在职',
      note: cellText(map.has('备注') ? row.getCell(col('备注')) : undefined),
      months
    })
    plan.add++
  }
  if (badModes.size) {
    plan.warnings.push(
      `这些计薪方式不认识，先按月薪制存：${[...badModes].join('、')}。可填 ${SALARY_MODES.join(' / ')}。`
    )
  }
  void now
  out.plans.push(plan)
}

/** 贷款 */
function parseLoanSheet(ws: ExcelJS.Worksheet, out: Parsed): void {
  const plan: SheetPlan = { sheet: ws.name, target: '账本·借入与还款', add: 0, update: 0, skip: 0, warnings: [] }
  let map: Map<string, number>
  try {
    map = mustHave(ws, ['日期', '类型', '金额'])
  } catch (e) {
    plan.warnings.push(e instanceof Error ? e.message : String(e))
    out.plans.push(plan)
    return
  }
  const col = (n: string): number => map.get(n) ?? 0
  const now = Date.now()
  const loans: Row[] = []
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const date = cellDate(row.getCell(col('日期')))
    const type = cellText(row.getCell(col('类型')))
    if (!date || (type !== '借入' && type !== '还款')) {
      plan.skip++
      continue
    }
    const lender = cellText(
      map.has('出借方/收款方') ? row.getCell(col('出借方/收款方')) : undefined
    )
    loans.push({
      id: `loan-${shortHash(`${date}|${type}|${lender}`)}`,
      date,
      type,
      lender,
      amount: round2(cellNum(row.getCell(col('金额')))),
      note: cellText(map.has('备注') ? row.getCell(col('备注')) : undefined),
      updatedAt: now
    })
    plan.add++
  }
  out.ledger.loans = loans
  out.plans.push(plan)
}

/* ------------------------------ 解析整本 ------------------------------ */

async function parseWorkbook(filePath: string): Promise<Parsed> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(filePath)
  const out = emptyParsed()

  const HANDLERS: Record<string, (ws: ExcelJS.Worksheet) => void> = {
    收入日报: (ws) => parseIncomeSheet(ws, out),
    支出明细: (ws) => parsePurchaseSheet(ws, out),
    上月余欠: (ws) => parseOpeningSheet(ws, out),
    报价: (ws) => parseQuoteSheet(ws, out),
    库存品档: (ws) => parseStockItemSheet(ws, out),
    盘点单: (ws) => parseStockCountSheet(ws, out),
    销售日报: (ws) => parseSalesSheet(ws, out),
    员工与工资: (ws) => parseSalarySheet(ws, out),
    贷款: (ws) => parseLoanSheet(ws, out)
  }

  for (const ws of wb.worksheets) {
    const h = HANDLERS[ws.name]
    if (h) {
      try {
        h(ws)
      } catch (e) {
        out.warnings.push(`「${ws.name}」读的时候出错：${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }
  parseDishSheets(wb, out)

  const known = new Set([
    ...Object.keys(HANDLERS),
    '菜品',
    '菜品用料',
    '供货商汇总'
  ])
  const unknown = wb.worksheets.map((w) => w.name).filter((n) => !known.has(n))
  if (unknown.length) {
    out.warnings.push(`这些 sheet 不属于本工作台模板，跳过：${unknown.join('、')}`)
  }
  if (wb.getWorksheet('供货商汇总')) {
    out.warnings.push('「供货商汇总」是算出来的，只读，导入时忽略。')
  }
  if (out.plans.length === 0) {
    out.warnings.push('这文件里一张认得出的表都没有，确认导的是「整本工作簿」导出的那个 xlsx。')
  }
  return out
}

/* ------------------------------ 合并入库 ------------------------------ */

/** 按 id 覆盖（有就替换、没有就追加），返回 [新增数, 覆盖数] */
function upsert<T extends { id: string }>(target: T[], incoming: T[]): [number, number] {
  const idx = new Map<string, number>()
  target.forEach((x, i) => idx.set(x.id, i))
  let add = 0
  let upd = 0
  for (const item of incoming) {
    const i = idx.get(item.id)
    if (i === undefined) {
      target.push(item)
      idx.set(item.id, target.length - 1)
      add++
    } else {
      target[i] = item
      upd++
    }
  }
  return [add, upd]
}

async function commit(filePath: string, parsed: Parsed): Promise<void> {
  const now = Date.now()

  // ---- 账本 ----
  if (
    parsed.ledger.sales ||
    parsed.ledger.purchases ||
    parsed.ledger.openings ||
    parsed.ledger.quotes ||
    parsed.ledger.loans
  ) {
    const data = await readJson<LedgerFile>('ledger.json', {
      sales: [],
      purchases: [],
      openings: [],
      quotes: [],
      recipes: [],
      loans: []
    })
    if (parsed.ledger.sales) upsert(data.sales as never[], parsed.ledger.sales as never[])
    if (parsed.ledger.purchases) upsert(data.purchases as never[], parsed.ledger.purchases as never[])
    if (parsed.ledger.openings) upsert(data.openings as never[], parsed.ledger.openings as never[])
    if (parsed.ledger.quotes) upsert(data.quotes as never[], parsed.ledger.quotes as never[])
    if (parsed.ledger.loans) upsert(data.loans as never[], parsed.ledger.loans as never[])
    await writeJson('ledger.json', data)
  }

  // ---- 报价库 ----
  if (parsed.quoteItems.length) {
    const data = await readJson<QuoteFile>('quote.json', { items: [], pinned: {}, updatedAt: now })
    const list = data.items as { id: string; name: string; unit: string; supplier: string; date: string }[]
    // 同一个「品名+单位+供货商+报价日」只留一条，避免同一份表导两次变成两行
    const seen = new Set<string>()
    const fresh = parsed.quoteItems.filter((q) => {
      const key = `${q.name}|${q.unit}|${q.supplier}|${q.date}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    // 库里已有同一条报价就保留原 id，别因为导一次就换主键
    for (const inc of fresh) {
      const hit = list.find(
        (x) =>
          x.name === inc.name &&
          x.unit === inc.unit &&
          x.supplier === inc.supplier &&
          x.date === inc.date
      )
      if (hit) inc.id = hit.id
    }
    upsert(list as never[], fresh as never[])
    await writeJson('quote.json', { ...data, items: list, updatedAt: now })
  }

  // ---- 菜品 ----
  if (parsed.dishItems.length) {
    const data = await readJson<DishFile>('dish.json', { items: [], updatedAt: now })
    const list = data.items as { id: string; name: string }[]
    // 同名菜保留原来的 id，别因为导一次就换 key，把历史引用打断
    for (const inc of parsed.dishItems) {
      const hit = list.find((x) => x.name === inc.name)
      if (hit) inc.id = hit.id
    }
    upsert(list as never[], parsed.dishItems as never[])
    await writeJson('dish.json', { ...data, items: list, updatedAt: now })
  }

  // ---- 库存 ----
  if (parsed.stockItems.length || parsed.stockCounts.length) {
    const data = await readJson<StockFile>('stock.json', { items: [], counts: [], updatedAt: now })
    for (const inc of parsed.stockItems) {
      const hit = data.items.find(
        (x) => x.product === inc.product && x.unit === inc.unit
      ) as Row | undefined
      if (hit) {
        hit.safetyQty = inc.safetyQty
        hit.updatedAt = inc.updatedAt
      } else {
        data.items.push(inc)
      }
    }
    for (const inc of parsed.stockCounts) {
      const i = data.counts.findIndex((c) => c.date === inc.date)
      if (i >= 0) data.counts[i] = inc
      else data.counts.push(inc)
    }
    await writeJson('stock.json', { ...data, updatedAt: now })
  }

  // ---- 销售 ----
  if (parsed.salesDays.length) {
    const data = await readJson<SalesFile>('sales.json', { days: [], updatedAt: now })
    for (const inc of parsed.salesDays) {
      const i = data.days.findIndex((d) => d.date === inc.date)
      if (i >= 0) data.days[i] = inc
      else data.days.push(inc)
    }
    await writeJson('sales.json', { ...data, updatedAt: now })
  }

  // ---- 薪酬 ----
  if (parsed.employees.length) {
    const data = await readJson<SalaryFile>('salary.json', {
      params: { dayStd: 30, restStd: 2 },
      employees: [],
      updatedAt: now
    })
    for (const inc of parsed.employees) {
      const hit = data.employees.find((e) => e.name === inc.name) as Row | undefined
      if (hit) {
        // 保留原 id 和 params，只换表里带来的字段
        inc.id = hit.id
        Object.assign(hit, { ...inc, note: inc.note ?? hit.note })
      } else {
        data.employees.push(inc)
      }
    }
    await writeJson('salary.json', { ...data, updatedAt: now })
  }

  void logInfo(
    'workbook-import',
    `导入 ${filePath}：账本 ${parsed.ledger.sales?.length ?? 0} 天 / 进货 ${
      parsed.ledger.purchases?.length ?? 0
    } 笔 / 报价 ${parsed.quoteItems.length} 条 / 菜品 ${parsed.dishItems.length} 道 / 库存 ${
      parsed.stockItems.length
    } 品 / 盘点 ${parsed.stockCounts.length} 张 / 销售 ${parsed.salesDays.length} 天 / 员工 ${
      parsed.employees.length
    } 人`
  )
}

/* ------------------------------ 对外接口 ------------------------------ */

function summarize(parsed: Parsed, file: string): WorkbookImportResult {
  const totalAdd = parsed.plans.reduce((s, p) => s + p.add, 0)
  return {
    ok: true,
    file,
    plans: parsed.plans,
    totalAdd,
    totalUpdate: 0,
    warnings: parsed.warnings
  }
}

async function pickWorkbook(): Promise<string | null> {
  // AIJIA_IMPORT_PATH 只给无人值守自测用，正常使用不设这个变量就走弹窗
  const forced = process.env.AIJIA_IMPORT_PATH
  if (forced) return forced
  const projFolder = await getActiveProjectFolder()
  const res = await dialog.showOpenDialog({
    title: '选择要导入的工作簿',
    defaultPath: projFolder || undefined,
    properties: ['openFile'],
    filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
  })
  if (res.canceled || res.filePaths.length === 0) return null
  return res.filePaths[0]
}

export async function previewWorkbookImport(): Promise<WorkbookImportResult> {
  const file = await pickWorkbook()
  if (!file) return { ok: false, canceled: true, plans: [], totalAdd: 0, totalUpdate: 0, warnings: [] }
  try {
    const parsed = await parseWorkbook(file)
    return summarize(parsed, file)
  } catch (e) {
    void reportError('workbook-import:preview', e)
    return {
      ok: false,
      file,
      plans: [],
      totalAdd: 0,
      totalUpdate: 0,
      warnings: [],
      error: e instanceof Error ? e.message : String(e)
    }
  }
}

export async function runWorkbookImport(file: string): Promise<WorkbookImportResult> {
  try {
    const parsed = await parseWorkbook(file)
    if (parsed.plans.length === 0) {
      return {
        ok: false,
        file,
        plans: [],
        totalAdd: 0,
        totalUpdate: 0,
        warnings: parsed.warnings,
        error: '没认出一张表，什么都没写。'
      }
    }
    await backupFiles(['ledger.json', 'quote.json', 'dish.json', 'stock.json', 'sales.json', 'salary.json'])
    await commit(file, parsed)
    return summarize(parsed, file)
  } catch (e) {
    void reportError('workbook-import:run', e)
    return {
      ok: false,
      file,
      plans: [],
      totalAdd: 0,
      totalUpdate: 0,
      warnings: [],
      error: e instanceof Error ? e.message : String(e)
    }
  }
}

export function registerWorkbookImportIpc(): void {
  ipcMain.handle('workbook:import:preview', () => previewWorkbookImport())
  ipcMain.handle('workbook:import:run', (_e, file: string) => runWorkbookImport(file))
}