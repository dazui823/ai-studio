import { ipcMain, dialog } from 'electron'
import ExcelJS from 'exceljs'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDbDir } from './paths'
import { writeJsonAtomic } from './fs-safe'
import { getActiveProjectFolder } from './db.service'
import { logInfo, reportError } from './logger.service'
import { CATEGORY_RULES } from './dish.calc'
import { nameCategoryOf } from './dish-name-cat'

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

/* ---------- 菜品表的列名别名 ---------- */
/*
 * 收银机导出的菜品库跟本工作台模板叫法不一样，同一列有好几个名字。
 * 表头也不一定在第一行（那边前面常有两行标题），所以往下找。
 */
const DISH_NAME_COLS = ['菜名', '菜品名称', '品名', '菜品']
const DISH_PRICE_COLS = ['售价', '售卖价', '价格', '单价']
const DISH_CAT_COLS = ['分类', '基础分类', '类别', '品类']
const DISH_SPEC_COLS = ['规格名称', '规格']
const DISH_AUX_COLS = ['辅料成本', '辅料']
const DISH_SEASON_COLS = ['调料成本', '调料']
const DISH_FUEL_COLS = ['燃料成本', '燃料']
const DISH_NOTE_COLS = ['备注', '说明']

interface HeaderHit {
  /** 表头所在行号（1 起），数据从下一行开始 */
  row: number
  map: Map<string, number>
}

/** 在头 12 行里找表头：命中任意一个候选列名就算 */
function findHeaderRow(ws: ExcelJS.Worksheet, keys: string[]): HeaderHit | null {
  const limit = Math.min(ws.rowCount, 12)
  for (let r = 1; r <= limit; r++) {
    const row = ws.getRow(r)
    const map = new Map<string, number>()
    for (let c = 1; c <= row.cellCount; c++) {
      const t = cellText(row.getCell(c))
      if (t && !map.has(t)) map.set(t, c)
    }
    if (keys.some((k) => map.has(k))) return { row: r, map }
  }
  return null
}

/** 按候选名单找第一个存在的列名 */
function pickCol(map: Map<string, number>, names: string[]): string | null {
  for (const n of names) if (map.has(n)) return n
  return null
}

/* ---------- 收银机「基础分类」→ 本工作台成本分类 ---------- */
/*
 * 收银机那边按卖点分（爽口·凉菜、精美·融合菜…），本工作台按成本口径分七类
 * （凉菜/特色菜/素菜/热菜/汤羹/主食/甜品），毛利率目标线挂在这七类上。
 * key 是去掉分隔点后的写法，因为那边一会儿用「·」一会儿用「•」。
 */
const COST_CAT_BY_BASE: Record<string, string> = {
  爽口凉菜: '凉菜',
  健康素菜: '素菜',
  精美融合菜: '热菜',
  海味尝鲜: '热菜',
  汤羹美味: '汤羹',
  主食: '主食',
  特色主食: '主食',
  本店特色菜: '特色菜',
  招牌必点菜: '特色菜',
  甜蜜甜品: '甜品',
  赠品小吃: '主食',
  抖音团购菜系: '热菜',
  春节档菜品: '热菜',
  小料搭配: '其它'
}

/** 这些不是能算出品成本的菜：酒水、饮料、包装、住宿、套餐 */
const NOT_DISH_BASE_CATS = new Set([
  '白酒专区',
  '啤酒专区',
  '饮料酸奶',
  '餐盒',
  '住宿',
  '套餐系列'
])

/**
 * 把基础分类归到七类成本分类；认不得就原样留着，让它在页面上露出来好排查。
 * 菜名校正表优先：收银机把 179 道菜塞在「不在菜单中展示的菜品」里，那批没有真分类，
 * 只能按菜名一道道判（见 dish-name-cat.ts）。
 */
function costCategoryOf(base: string, name?: string): string {
  const fixed = name ? nameCategoryOf(name) : null
  if (fixed) return fixed
  const b = base.trim()
  if (!b) return '热菜'
  const key = b.replace(/[·•・.\s]/g, '')
  return COST_CAT_BY_BASE[key] ?? b
}

/* ------------------------------ 结果类型 ------------------------------ */

export interface DishImportResult {
  ok: boolean
  canceled?: boolean
  file?: string
  /** 认作菜品表的那张 sheet 名 */
  sheet?: string
  /** 读到几道菜 */
  total: number
  /** 顺带读到几条用料 */
  lines: number
  warnings: string[]
  error?: string
}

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
  await writeJsonAtomic(join(resolveDbDir(), name), data)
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

/** 菜品 + 菜品用料（两张表要一起看）。pick 传了就用指定的表，不按 sheet 名找 */
function parseDishSheets(
  wb: ExcelJS.Workbook,
  out: Parsed,
  pick?: { dish: ExcelJS.Worksheet; lines: ExcelJS.Worksheet | null }
): void {
  const ws = pick ? pick.dish : wb.getWorksheet('菜品')
  if (!ws) return
  const plan: SheetPlan = { sheet: ws.name, target: '菜单/菜品库', add: 0, update: 0, skip: 0, warnings: [] }
  // 表头往下找，列名认别名：收银机那边是「菜品名称 / 基础分类 / 规格名称 / 售卖价」
  const hit = findHeaderRow(ws, DISH_NAME_COLS)
  if (!hit) {
    plan.warnings.push(
      `「${ws.name}」前 12 行里没找到「菜名」或「菜品名称」这列表头，整张跳过。`
    )
    out.plans.push(plan)
    return
  }
  const map = hit.map
  const nameCol = pickCol(map, DISH_NAME_COLS)
  const priceCol = pickCol(map, DISH_PRICE_COLS)
  const catCol = pickCol(map, DISH_CAT_COLS)
  const specCol = pickCol(map, DISH_SPEC_COLS)
  const auxCol = pickCol(map, DISH_AUX_COLS)
  const seasonCol = pickCol(map, DISH_SEASON_COLS)
  const fuelCol = pickCol(map, DISH_FUEL_COLS)
  const noteCol = pickCol(map, DISH_NOTE_COLS)

  // 先把用料表读成 菜名 → 主料行
  const linesByDish = new Map<string, Row[]>()
  const wsLine = pick ? pick.lines : wb.getWorksheet('菜品用料')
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
  let notDish = 0
  /** 按列名取单元格；列不存在就返回 undefined，不要传 0 给 getCell（ExcelJS 会抛越界） */
  const cellAt = (row: ExcelJS.Row, header: string | null): ExcelJS.Cell | undefined => {
    if (!header) return undefined
    const c = map.get(header) ?? 0
    return c > 0 ? row.getCell(c) : undefined
  }
  // 先把「菜名 → 基础分类」扫一遍：春节档那批在菜名后加了 C 当标记，
  // 要能顺着本体找到它的真分类（清炖羊肉C 跟着清炖羊肉走），不能一律当热菜。
  const baseOfName = new Map<string, string>()
  for (let r = hit.row + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const n = cellText(cellAt(row, nameCol))
    if (n) baseOfName.set(n, cellText(cellAt(row, catCol)))
  }

  for (let r = hit.row + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const rawName = cellText(cellAt(row, nameCol))
    if (!rawName) {
      plan.skip++
      continue
    }
    let baseCat = cellText(cellAt(row, catCol))
    // 菜名带 C 的，如果能找到同名本体，就沿用本体的分类（本体自己是春节档就不算）
    if (/C$/.test(rawName)) {
      const parent = baseOfName.get(rawName.replace(/C$/, ''))
      if (parent && parent !== baseCat) baseCat = parent
    }
    // 酒水、包装、住宿、套餐的，不进菜品库
    if (NOT_DISH_BASE_CATS.has(baseCat)) {
      plan.skip++
      notDish++
      continue
    }
    // 有「规格名称」且不是「标准」的，拼进菜名，免得大小份互相覆盖
    const spec = cellText(cellAt(row, specCol))
    const name = spec && spec !== '标准' ? `${rawName}（${spec}）` : rawName
    const category = costCategoryOf(baseCat, name)
    // 表里没有这一列，就按该品类的粗算默认值填，别让毛利率一进来就显示 100%
    const rule = CATEGORY_RULES.find((x) => x.category === category) ?? CATEGORY_RULES[3]
    const readOr = (header: string | null, fallback: number): number => {
      const c = cellAt(row, header)
      return c ? round2(cellNum(c)) : fallback
    }
    out.dishItems.push({
      id: `dish-${shortHash(name)}`,
      name,
      category,
      price: round2(cellNum(cellAt(row, priceCol))),
      auxCost: readOr(auxCol, rule.aux),
      seasoningCost: readOr(seasonCol, rule.seasoning),
      fuelCost: readOr(fuelCol, rule.fuel),
      lines: linesByDish.get(rawName) ?? [],
      note: cellText(cellAt(row, noteCol)),
      updatedAt: now
    })
    plan.add++
  }
  if (notDish > 0) {
    plan.warnings.push(
      `跳过 ${notDish} 条不属于菜品的：酒水、饮料、餐盒、住宿、套餐。`
    )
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
  ipcMain.handle('dish:import:preview', () => previewDishImport())
  ipcMain.handle('dish:import:run', (_e, file: string) => runDishImport(file))
}

/* ------------------------------ 只导菜品 ------------------------------ */
/*
 * 单独一条口子：只认「菜名」一列，售价有就读，分类/辅料/调料/燃料/备注/用料
 * 全都可以没有。写库时只碰 dish.json，账本、报价、库存、工资一概不碰。
 */

/** 先按名字找「菜品」，名字不对就找第一张表头带菜名列的表；带「用料」列的不算菜品表 */
function findDishSheet(wb: ExcelJS.Workbook): ExcelJS.Worksheet | null {
  const named = wb.getWorksheet('菜品')
  if (named && findHeaderRow(named, DISH_NAME_COLS)) return named
  for (const ws of wb.worksheets) {
    const hit = findHeaderRow(ws, DISH_NAME_COLS)
    if (hit && !hit.map.has('用料')) return ws
  }
  for (const ws of wb.worksheets) {
    if (findHeaderRow(ws, DISH_NAME_COLS)) return ws
  }
  return null
}

/** 用料表：必须有「菜名」和「用料」两列，且不能是菜品表自己 */
function findLineSheet(
  wb: ExcelJS.Workbook,
  dish: ExcelJS.Worksheet
): ExcelJS.Worksheet | null {
  const named = wb.getWorksheet('菜品用料')
  if (named && named !== dish && headerMap(named).has('用料')) return named
  for (const ws of wb.worksheets) {
    if (ws === dish) continue
    const m = headerMap(ws)
    if (m.has('菜名') && m.has('用料')) return ws
  }
  return null
}

async function parseDishFile(file: string): Promise<{
  sheet: string
  lines: number
  parsed: Parsed
}> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.readFile(file)
  const dish = findDishSheet(wb)
  if (!dish) {
    throw new Error(
      '这个文件里没找到带「菜名」列的表。第一行要有「菜名」，售价那一列有就导、没有就记 0。'
    )
  }
  const line = findLineSheet(wb, dish)
  const out = emptyParsed()
  parseDishSheets(wb, out, { dish, lines: line })
  return { sheet: dish.name, lines: out.dishItems.reduce((s, d) => s + (d.lines as Row[]).length, 0), parsed: out }
}

/** 只写 dish.json，同名菜保留原 id */
async function commitDishOnly(parsed: Parsed): Promise<void> {
  if (!parsed.dishItems.length) return
  const now = Date.now()
  const data = await readJson<DishFile>('dish.json', { items: [], updatedAt: now })
  const list = data.items as { id: string; name: string }[]
  for (const inc of parsed.dishItems) {
    const hit = list.find((x) => x.name === inc.name)
    if (hit) inc.id = hit.id
  }
  upsert(list as never[], parsed.dishItems as never[])
  await writeJson('dish.json', { ...data, items: list, updatedAt: now })
}

async function pickDishFile(): Promise<string | null> {
  const forced = process.env.AIJIA_IMPORT_PATH
  if (forced) return forced
  const projFolder = await getActiveProjectFolder()
  const res = await dialog.showOpenDialog({
    title: '选择菜品表',
    defaultPath: projFolder || undefined,
    properties: ['openFile'],
    filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
  })
  if (res.canceled || res.filePaths.length === 0) return null
  return res.filePaths[0]
}

export async function previewDishImport(): Promise<DishImportResult> {
  const file = await pickDishFile()
  if (!file) return { ok: false, canceled: true, total: 0, lines: 0, warnings: [] }
  try {
    const { sheet, lines, parsed } = await parseDishFile(file)
    return {
      ok: true,
      file,
      sheet,
      total: parsed.dishItems.length,
      lines,
      warnings: parsed.plans.flatMap((p) => p.warnings)
    }
  } catch (e) {
    void reportError('dish-import:preview', e)
    return {
      ok: false,
      file,
      total: 0,
      lines: 0,
      warnings: [],
      error: e instanceof Error ? e.message : String(e)
    }
  }
}

export async function runDishImport(file: string): Promise<DishImportResult> {
  try {
    const { sheet, lines, parsed } = await parseDishFile(file)
    if (!parsed.dishItems.length) {
      return { ok: false, file, sheet, total: 0, lines: 0, warnings: [], error: '这张表里没读到菜名，什么都没写。' }
    }
    await backupFiles(['dish.json'])
    await commitDishOnly(parsed)
    void logInfo('dish-import', `导入 ${file}：${parsed.dishItems.length} 道菜 / ${lines} 条用料`)
    return {
      ok: true,
      file,
      sheet,
      total: parsed.dishItems.length,
      lines,
      warnings: parsed.plans.flatMap((p) => p.warnings)
    }
  } catch (e) {
    void reportError('dish-import:run', e)
    return {
      ok: false,
      file,
      total: 0,
      lines: 0,
      warnings: [],
      error: e instanceof Error ? e.message : String(e)
    }
  }
}