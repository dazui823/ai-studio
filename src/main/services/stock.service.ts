import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDbDir } from './paths'
import { writeJsonAtomic } from './fs-safe'
import { readQuote } from './quote.service'
import { readLedger } from './ledger.service'
import { latestPriceMap } from './dish.calc'
import { buildStockView, buildUsage, type StockView, type UsageView } from './stock.calc'

/**
 * 库存台账（3.1-M9）
 *
 * 只做一件事：定期盘点，看手里还剩多少货、值多少钱。
 * 出库记不准，所以不做出入库流水，倒挤消耗（期初 + 进货 − 期末）。
 *
 * 文件：<db>/stock.json。第一次读不到就按报价表的品名落一份示例品档和两张盘点单。
 * 每次写之前把旧文件复制成 stock.json.bak。
 */

/** 品档：一个品名一条，安全线在这儿改 */
export interface StockItem {
  /** 品名 + 单位唯一，跟报价表保持一致才对得上价 */
  product: string
  unit: string
  safetyQty: number
  updatedAt: number
}

export interface StockCountLine {
  product: string
  unit: string
  qty: number
}

/** 一次盘点 = 一条 */
export interface StockCount {
  id: string
  /** YYYY-MM-DD */
  date: string
  lines: StockCountLine[]
  note: string
  updatedAt: number
}

/** 入库单的一行商品。单价 × 数量 = 金额，金额还是认单据上的原数 */
export interface StockInLine {
  product: string
  unit: string
  qty: number
  /** 元/单位 */
  price: number
  amount: number
}

/**
 * 入库单：一次进货的明细（3.1-M21）
 *
 * 跟盘点单是两回事：
 * - 盘点单是「我数了一遍，手里还剩多少」，用于校正
 * - 入库单是「这天从谁进的、进了多少」，用于正推账面数量
 * 一张进货单据识别出来就是一条入库单，列表在 stockIns 里按日期倒序。
 */
export interface StockInRecord {
  id: string
  /** 入库日期 YYYY-MM-DD */
  date: string
  supplier: string
  /** 单据识别 / 手输 */
  source: '单据' | '手输'
  lines: StockInLine[]
  /** 合计金额，不传就按明细加总 */
  amount: number
  note: string
  updatedAt: number
}

export interface StockData {
  items: StockItem[]
  counts: StockCount[]
  /** 入库流水，老文件没有这个字段时按空数组处理 */
  stockIns: StockInRecord[]
  updatedAt: number
}

export interface StockCountInput {
  id?: string
  date: string
  lines: StockCountLine[]
  note?: string
}

export interface StockInInput {
  id?: string
  date: string
  supplier: string
  source?: '单据' | '手输'
  lines: Array<{ product: string; unit?: string; qty: number; price?: number; amount?: number }>
  note?: string
}

export interface StockViewPayload {
  view: StockView
  usage: UsageView | null
  counts: StockCount[]
  items: StockItem[]
  /** 入库流水，日期倒序 */
  stockIns: StockInRecord[]
  today: string
  /** 报价表里有多少个品名，零的话整页数字都是空的 */
  quoteKinds: number
}

function today(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function shiftDate(base: string, days: number): string {
  const t = Date.parse(`${base}T00:00:00`)
  if (!Number.isFinite(t)) return base
  const d = new Date(t + days * 86400000)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 示例盘点挑的几样，报价表里有才用 */
const SEED_PICKS: Array<[string, string, number]> = [
  ['五花肉', '斤', 24],
  ['土豆', '斤', 26],
  ['大白菜', '斤', 18],
  ['鸡蛋', '斤', 14],
  ['豆腐', '斤', 6],
  ['大米', '袋', 1.5],
  ['面粉', '袋', 1],
  ['大豆油', '件', 0.8],
  ['鲤鱼', '斤', 8],
  ['冻带鱼', '件', 0.5]
]

/** 安全线示例，让「低于安全线」这张卡有东西看 */
const SEED_SAFETY: Record<string, number> = {
  五花肉: 20,
  土豆: 40,
  大米: 2,
  大豆油: 2
}

async function seedData(): Promise<StockData> {
  const quote = await readQuote()
  const seen = new Set<string>()
  const items: StockItem[] = []
  for (const q of quote.items) {
    const key = `${q.name}|${q.unit}`
    if (seen.has(key) || !q.name) continue
    seen.add(key)
    items.push({
      product: q.name,
      unit: q.unit,
      safetyQty: SEED_SAFETY[q.name] ?? 0,
      updatedAt: 0
    })
  }

  // 两张盘点单，隔 11 天，这样一打开就能看见倒挤出来的消耗
  const end = shiftDate(today(), -2)
  const start = shiftDate(end, -11)
  const picks = SEED_PICKS.filter((p) => seen.has(`${p[0]}|${p[1]}`))

  const counts: StockCount[] = []
  if (picks.length > 0) {
    counts.push({
      id: 'count-seed-01',
      date: start,
      note: '月初盘点（示例）',
      lines: picks.map((p) => ({ product: p[0], unit: p[1], qty: p[2] })),
      updatedAt: 0
    })
    counts.push({
      id: 'count-seed-02',
      date: end,
      note: '最近一次盘点（示例）',
      lines: picks.map((p) => ({
        product: p[0],
        unit: p[1],
        // 期末通常比期初少，按六成留
        qty: Math.round(p[2] * 0.62 * 100) / 100
      })),
      updatedAt: 0
    })
  }

  return { items, counts, stockIns: [], updatedAt: 0 }
}

async function dataPath(): Promise<string> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  return join(dir, 'stock.json')
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function normalize(raw: Partial<StockData> | null | undefined): StockData {
  const items: StockItem[] = []
  const seen = new Set<string>()
  for (const it of Array.isArray(raw?.items) ? raw.items : []) {
    if (!it || typeof it.product !== 'string' || !it.product.trim()) continue
    const product = it.product.trim()
    const unit = typeof it.unit === 'string' ? it.unit.trim() : ''
    const key = `${product}|${unit}`
    if (seen.has(key)) continue
    seen.add(key)
    items.push({
      product,
      unit,
      safetyQty: Math.max(0, num(it.safetyQty)),
      updatedAt: num(it.updatedAt)
    })
  }

  const counts: StockCount[] = []
  for (const c of Array.isArray(raw?.counts) ? raw.counts : []) {
    if (!c || typeof c.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(c.date)) continue
    const lines: StockCountLine[] = []
    for (const l of Array.isArray(c.lines) ? c.lines : []) {
      if (!l || typeof l.product !== 'string' || !l.product.trim()) continue
      const qty = num(l.qty)
      if (qty < 0) continue
      lines.push({
        product: l.product.trim(),
        unit: typeof l.unit === 'string' ? l.unit.trim() : '',
        qty
      })
    }
    counts.push({
      id: typeof c.id === 'string' && c.id ? c.id : `count-${c.date}`,
      date: c.date,
      lines,
      note: typeof c.note === 'string' ? c.note : '',
      updatedAt: num(c.updatedAt)
    })
  }

  // 入库流水：老文件没这个字段，当空数组；单行数据坏了就跳过这一行，不拖垮整页
  const stockIns: StockInRecord[] = []
  for (const r of Array.isArray(raw?.stockIns) ? raw.stockIns : []) {
    if (!r || typeof r.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) continue
    if (typeof r.supplier !== 'string' || !r.supplier.trim()) continue
    const lines: StockInLine[] = []
    for (const l of Array.isArray(r.lines) ? r.lines : []) {
      if (!l || typeof l.product !== 'string' || !l.product.trim()) continue
      const qty = round2(num(l.qty))
      if (qty <= 0) continue
      const amount = round2(num(l.amount))
      const price = num(l.price) > 0 ? round2(num(l.price)) : amount > 0 ? round2(amount / qty) : 0
      lines.push({
        product: l.product.trim(),
        unit: typeof l.unit === 'string' ? l.unit.trim() : '',
        qty,
        price,
        amount
      })
    }
    if (lines.length === 0) continue
    const sum = round2(lines.reduce((s, x) => s + x.amount, 0))
    stockIns.push({
      id: typeof r.id === 'string' && r.id ? r.id : `in-${r.date}-${stockIns.length + 1}`,
      date: r.date,
      supplier: r.supplier.trim(),
      source: r.source === '单据' ? '单据' : '手输',
      lines,
      // 合计认原数，没有才按明细加总
      amount: num(r.amount) > 0 ? round2(num(r.amount)) : sum,
      note: typeof r.note === 'string' ? r.note : '',
      updatedAt: num(r.updatedAt)
    })
  }

  return { items, counts, stockIns, updatedAt: num(raw?.updatedAt) }
}

async function readRaw(): Promise<StockData> {
  const file = await dataPath()
  if (!existsSync(file)) {
    const fresh = await seedData()
    await writeJsonAtomic(file, fresh)
    return fresh
  }
  try {
    const raw = await fs.readFile(file, 'utf-8')
    return normalize(JSON.parse(raw) as Partial<StockData>)
  } catch {
    return await seedData()
  }
}

async function backup(file: string): Promise<void> {
  if (!existsSync(file)) return
  try {
    await fs.copyFile(file, `${file}.bak`)
  } catch {
    // 备份失败不阻断写入
  }
}

async function writeRaw(data: StockData): Promise<StockData> {
  const file = await dataPath()
  const next: StockData = { ...data, updatedAt: Date.now() }
  await backup(file)
  await writeJsonAtomic(file, next)
  return next
}

let writeChain: Promise<unknown> = Promise.resolve()

function queued<T>(task: () => Promise<T>): Promise<T> {
  const run = writeChain.then(task, task)
  writeChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

/** 一次把报表算完丢给前端，省得前端自己拉三份数据拼 */
export async function getStockView(): Promise<StockViewPayload> {
  const data = await readRaw()
  const quote = await readQuote()
  const ledger = await readLedger()
  const priceMap = latestPriceMap(quote.items, quote.pinned)

  const todayStr = today()
  return {
    view: buildStockView(data.items, data.counts, data.stockIns, priceMap, todayStr),
    usage: buildUsage(
      data.counts,
      data.stockIns,
      ledger.purchases,
      priceMap,
      data.items.filter((it) => it.product).length
    ),
    counts: data.counts.slice().sort((a, b) => b.date.localeCompare(a.date)),
    items: data.items,
    stockIns: data.stockIns.slice().sort((a, b) => b.date.localeCompare(a.date)),
    today: todayStr,
    quoteKinds: new Set(quote.items.map((q) => `${q.name}|${q.unit}`)).size
  }
}

export function saveStockCount(input: StockCountInput): Promise<StockViewPayload> {
  return queued(async () => {
    const data = await readRaw()
    const date = (input.date || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('盘点日期得是 2026-12-14 这种格式')

    const lines: StockCountLine[] = []
    for (const l of Array.isArray(input.lines) ? input.lines : []) {
      const product = (l.product || '').trim()
      const qty = num(l.qty)
      if (!product) continue
      if (qty < 0) continue
      lines.push({ product, unit: (l.unit || '').trim(), qty })
    }
    if (lines.length === 0) throw new Error('盘点数量全是 0，这条盘点没内容')

    // 一天只留一张：同一天再盘，覆盖上一张。
    // 留着两张同日的会让倒挤算不出消耗（期初和期末成了同一天），页面上的「上期消耗」会直接消失。
    const counts = data.counts.filter((c) => c.date !== date)
    counts.push({
      id: `count-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      date,
      lines,
      note: input.note ?? '',
      updatedAt: Date.now()
    })

    await writeRaw({ ...data, counts })
    return await getStockView()
  })
}

/**
 * 存一张入库单。传 id 就是改，不传就是新增。
 * 合计按明细加总；单价没填就按 金额 ÷ 数量 反算，金额没填就按 单价 × 数量 补。
 */
export function saveStockIn(input: StockInInput): Promise<StockViewPayload> {
  return queued(async () => {
    const data = await readRaw()
    const date = (input.date || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('入库日期得是 2026-12-14 这种格式')
    const supplier = (input.supplier || '').trim()
    if (!supplier) throw new Error('供货商不能空着')

    const lines: StockInLine[] = []
    for (const l of Array.isArray(input.lines) ? input.lines : []) {
      const product = (l.product || '').trim()
      if (!product) continue
      const qty = round2(num(l.qty))
      if (qty <= 0) continue
      const amount = round2(num(l.amount))
      const price = num(l.price) > 0 ? round2(num(l.price)) : amount > 0 ? round2(amount / qty) : 0
      lines.push({
        product,
        unit: (l.unit || '').trim(),
        qty,
        price,
        amount: amount > 0 ? amount : round2(price * qty)
      })
    }
    if (lines.length === 0) throw new Error('一行商品都没有，这张入库单没内容')

    const id = (input.id || '').trim()
    const list = data.stockIns.slice()
    const idx = id ? list.findIndex((r) => r.id === id) : -1
    const record: StockInRecord = {
      id:
        idx >= 0
          ? list[idx].id
          : `in-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      date,
      supplier,
      source: input.source === '单据' ? '单据' : '手输',
      lines,
      amount: round2(lines.reduce((s, x) => s + x.amount, 0)),
      note: typeof input.note === 'string' ? input.note : '',
      updatedAt: Date.now()
    }
    if (idx >= 0) list[idx] = record
    else list.push(record)

    // 入库出现的新品名自动补进品档，否则这张单的数量在库存清单里看不见
    const items = data.items.slice()
    const seen = new Set(items.map((it) => `${it.product}|${it.unit}`))
    for (const l of lines) {
      const k = `${l.product}|${l.unit}`
      if (seen.has(k)) continue
      seen.add(k)
      items.push({ product: l.product, unit: l.unit, safetyQty: 0, updatedAt: Date.now() })
    }

    await writeRaw({ ...data, stockIns: list, items })
    return await getStockView()
  })
}

export function deleteStockIn(id: string): Promise<StockViewPayload> {
  return queued(async () => {
    const data = await readRaw()
    await writeRaw({ ...data, stockIns: data.stockIns.filter((r) => r.id !== id) })
    return await getStockView()
  })
}

export function deleteStockCount(id: string): Promise<StockViewPayload> {
  return queued(async () => {
    const data = await readRaw()
    await writeRaw({ ...data, counts: data.counts.filter((c) => c.id !== id) })
    return await getStockView()
  })
}

/** 改某样货的安全线，0 就是不管 */
export function saveSafetyLine(product: string, unit: string, safetyQty: number): Promise<StockViewPayload> {
  return queued(async () => {
    const data = await readRaw()
    const unitStr = (unit || '').trim()
    const items = data.items.map((it) =>
      it.product === product && it.unit === unitStr
        ? { ...it, safetyQty: Math.max(0, Math.round(num(safetyQty) * 100) / 100), updatedAt: Date.now() }
        : it
    )
    await writeRaw({ ...data, items })
    return await getStockView()
  })
}

export function resetStock(): Promise<StockViewPayload> {
  return queued(async () => {
    await writeRaw(await seedData())
    return await getStockView()
  })
}

export function registerStockIpc(): void {
  ipcMain.handle('stock:view', async () => getStockView())
  ipcMain.handle('stock:save', async (_e, input: StockCountInput) => saveStockCount(input))
  ipcMain.handle('stock:delete', async (_e, id: string) => deleteStockCount(id))
  ipcMain.handle('stock:safety', async (_e, product: string, unit: string, qty: number) =>
    saveSafetyLine(product, unit, qty)
  )
  ipcMain.handle('stock:reset', async () => resetStock())
  ipcMain.handle('stock:in:save', async (_e, input: StockInInput) => saveStockIn(input))
  ipcMain.handle('stock:in:delete', async (_e, id: string) => deleteStockIn(id))
}