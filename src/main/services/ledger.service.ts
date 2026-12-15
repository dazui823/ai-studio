import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDbDir } from './paths'
import { logInfo } from './logger.service'

/**
 * 账本数据层（3.1-M1）
 *
 * 两套账必须分开，混在一起就算错：
 * - 资金流：sales 里的 inflow / outflow / balance，含借贷、账户互转，只反映钱在哪个账户
 * - 营收：sales 里的 dining / lodging / banquet，只认真实营业收入
 * - 成本：purchases 的 amount（进货入账），用于月/年成本分析
 * - 应付：purchases 的 settle（当日结算）+ openings（上月余欠），用于跟供货商对账
 *
 * 所有金额以「元」存，保留到分；展示时再四舍五入，避免链式误差放大。
 */

export interface Money3 {
  wechat: number
  alipay: number
  cash: number
}

export type PayKind = '食材' | '酒水' | '餐具' | '消耗' | '工资'

/** 一天的销售与资金流水，一天一条。 */
export interface SalesDay {
  id: string
  date: string
  /** 营业收入（只认这个算营收） */
  dining: number
  lodging: number
  banquet: number
  /** 记录项，参与毛利率分析，不参与营收认定 */
  discount: number
  hospitality: number
  feeOther: number
  /** 资金流水 */
  inflow: Money3
  outflow: Money3
  balance: Money3
  note?: string
  source: '手输' | '导入'
  updatedAt: number
}

/** 进货 / 费用流水，一笔一条。(date, kind, supplier) 唯一，重复导入按覆盖处理。 */
export interface PurchaseItem {
  id: string
  date: string
  kind: PayKind
  supplier: string
  /** 进货入账金额（成本口径） */
  amount: number
  /** 当日结算付款（应付口径） */
  settle: number
  note?: string
  /** 商品名，录单时填，用来认小类 */
  product?: string
  /** 商品小类，按商品从报价表自动带出（蔬菜 / 冻品水产 …） */
  subKind?: string
  source: '手输' | '导入'
  updatedAt: number
}

/** 上月余欠，按 月份 + 类型 + 供货商 唯一。 */
export interface OpeningBalance {
  id: string
  month: string
  kind: PayKind
  supplier: string
  amount: number
}

/** 报价单价库，来自比价明细（已归一）。price 为 null 表示待定，不估算。 */
export interface QuoteItem {
  id: string
  product: string
  spec: string
  rawPrice: string
  price: number | null
  unit: string
  category: string
  updatedAt: number
}

export interface RecipeLine {
  product: string
  qty: number
  unit: string
  /** 手工价；填了就不查报价库 */
  price: number | null
}

/** 菜品配方（M4 用，M1 先建空表）。 */
export interface RecipeItem {
  id: string
  name: string
  price: number
  /** 调料折算率，如 0.05 */
  extraRate: number
  lines: RecipeLine[]
  updatedAt: number
}

/** 贷款：借进来一笔、还出去一笔，分开放 */
export interface LoanItem {
  id: string
  date: string
  type: '借入' | '还款'
  /** 出借方 / 收款方 */
  lender: string
  amount: number
  note?: string
  updatedAt: number
}

export interface LedgerData {
  sales: SalesDay[]
  purchases: PurchaseItem[]
  openings: OpeningBalance[]
  quotes: QuoteItem[]
  recipes: RecipeItem[]
  loans: LoanItem[]
  /** 各月月初的三个账户余额，键是 'YYYY-MM'。用来给当月第一天验算起点。 */
  bankOpenings: Record<string, Money3>
}

export const EMPTY_LEDGER: LedgerData = {
  sales: [],
  purchases: [],
  openings: [],
  quotes: [],
  recipes: [],
  loans: [],
  bankOpenings: {}
}

async function ledgerPath(): Promise<string> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  return join(dir, 'ledger.json')
}

export async function readLedger(): Promise<LedgerData> {
  const file = await ledgerPath()
  if (!existsSync(file)) return { ...EMPTY_LEDGER }
  try {
    const raw = await fs.readFile(file, 'utf-8')
    const data = JSON.parse(raw) as Partial<LedgerData>
    return {
      sales: data.sales ?? [],
      purchases: data.purchases ?? [],
      openings: data.openings ?? [],
      quotes: data.quotes ?? [],
      recipes: data.recipes ?? [],
      loans: data.loans ?? [],
      bankOpenings: data.bankOpenings ?? {}
    }
  } catch {
    // 文件坏了不静默清空：返回空但保留原文件，让下次写入前先被人看见
    return { ...EMPTY_LEDGER }
  }
}

export async function writeLedger(data: LedgerData): Promise<void> {
  const file = await ledgerPath()
  await fs.writeFile(file, JSON.stringify(data, null, 2), 'utf-8')
}

/**
 * 录入页草稿（3.1-M3 补）
 * 目的只有一个：忘了点保存、或者直接关窗口／断电，填的东西还在。
 * 存在 db/entry-draft.json，跟账本分开，草稿永远不参与计算。
 */
export interface EntryDraft {
  month: string
  savedAt: string
  rows: Array<Record<string, string>>
}

async function draftPath(): Promise<string> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  return join(dir, 'entry-draft.json')
}

export async function saveEntryDraft(draft: EntryDraft): Promise<void> {
  const file = await draftPath()
  await fs.writeFile(file, JSON.stringify(draft), 'utf-8')
}

export async function loadEntryDraft(): Promise<EntryDraft | null> {
  const file = await draftPath()
  if (!existsSync(file)) return null
  try {
    const raw = await fs.readFile(file, 'utf-8')
    return JSON.parse(raw) as EntryDraft
  } catch {
    return null
  }
}

export async function clearEntryDraft(): Promise<void> {
  const file = await draftPath()
  if (existsSync(file)) await fs.unlink(file)
}

/** 汇总，供页面顶部与后续看板使用。 */
export interface LedgerSummary {
  salesDays: number
  purchaseRows: number
  openingRows: number
  quoteRows: number
  recipeRows: number
  /** 营业收入合计 */
  revenueTotal: number
  /** 餐饮 / 住宿 / 婚宴 分项 */
  revenueDining: number
  revenueLodging: number
  revenueBanquet: number
  discountTotal: number
  hospitalityTotal: number
  /** 进货入账合计（成本口径） */
  purchaseTotal: number
  /** 结算付款合计（应付口径） */
  settleTotal: number
  /** 应付未付 = 上月余欠 + 进货 - 结算 */
  payableTotal: number
  firstDate: string
  lastDate: string
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

export function summarize(data: LedgerData): LedgerSummary {
  let revenueDining = 0
  let revenueLodging = 0
  let revenueBanquet = 0
  let discountTotal = 0
  let hospitalityTotal = 0
  for (const s of data.sales) {
    revenueDining += s.dining
    revenueLodging += s.lodging
    revenueBanquet += s.banquet
    discountTotal += s.discount
    hospitalityTotal += s.hospitality
  }

  let purchaseTotal = 0
  let settleTotal = 0
  for (const p of data.purchases) {
    purchaseTotal += p.amount
    settleTotal += p.settle
  }
  let openingTotal = 0
  for (const o of data.openings) openingTotal += o.amount

  const dates = data.sales.map((s) => s.date).sort()

  return {
    salesDays: data.sales.length,
    purchaseRows: data.purchases.length,
    openingRows: data.openings.length,
    quoteRows: data.quotes.length,
    recipeRows: data.recipes.length,
    revenueTotal: round2(revenueDining + revenueLodging + revenueBanquet),
    revenueDining: round2(revenueDining),
    revenueLodging: round2(revenueLodging),
    revenueBanquet: round2(revenueBanquet),
    discountTotal: round2(discountTotal),
    hospitalityTotal: round2(hospitalityTotal),
    purchaseTotal: round2(purchaseTotal),
    settleTotal: round2(settleTotal),
    payableTotal: round2(openingTotal + purchaseTotal - settleTotal),
    firstDate: dates[0] ?? '',
    lastDate: dates[dates.length - 1] ?? ''
  }
}

/** 按供货商汇总的应付明细，用于「我还欠谁钱」。 */
export interface PayableRow {
  kind: PayKind
  supplier: string
  opening: number
  purchase: number
  settle: number
  payable: number
}

export function payableBySupplier(data: LedgerData): PayableRow[] {
  const map = new Map<string, PayableRow>()
  const key = (kind: string, supplier: string) => `${kind}|${supplier}`
  const ensure = (kind: PayKind, supplier: string): PayableRow => {
    const k = key(kind, supplier)
    let row = map.get(k)
    if (!row) {
      row = { kind, supplier, opening: 0, purchase: 0, settle: 0, payable: 0 }
      map.set(k, row)
    }
    return row
  }
  for (const o of data.openings) ensure(o.kind, o.supplier).opening += o.amount
  for (const p of data.purchases) {
    const row = ensure(p.kind, p.supplier)
    row.purchase += p.amount
    row.settle += p.settle
  }
  const rows = [...map.values()].map((r) => ({
    ...r,
    opening: round2(r.opening),
    purchase: round2(r.purchase),
    settle: round2(r.settle),
    payable: round2(r.opening + r.purchase - r.settle)
  }))
  rows.sort((a, b) => b.payable - a.payable)
  return rows
}

/** 清空账本（只删数据不删文件依赖），写前先备份到 ledger-backup-时间戳.json。 */
export async function resetLedger(): Promise<void> {
  const file = await ledgerPath()
  if (existsSync(file)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    await fs.copyFile(file, join(resolveDbDir(), `ledger-backup-${stamp}.json`))
  }
  await writeLedger({ ...EMPTY_LEDGER })
}

/** 录入台提交的一行：只带要改的字段，没带的保持原值 */
export interface SalesInput {
  date: string
  dining?: number
  lodging?: number
  banquet?: number
  discount?: number
  hospitality?: number
  feeOther?: number
  inflow?: Money3
  outflow?: Money3
  balance?: Money3
}

/** 批量按日期 upsert 销售记录，一天一条。返回实际写入天数。 */
export async function upsertSalesBatch(items: SalesInput[]): Promise<number> {
  const data = await readLedger()
  const pick = (v: number | undefined, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? round2(v) : fallback
  let saved = 0

  for (const it of items) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(it.date)) continue
    const idx = data.sales.findIndex((s) => s.date === it.date)
    const base: SalesDay =
      idx >= 0
        ? data.sales[idx]
        : {
            id: `s-${it.date}`,
            date: it.date,
            dining: 0,
            lodging: 0,
            banquet: 0,
            discount: 0,
            hospitality: 0,
            feeOther: 0,
            inflow: { wechat: 0, alipay: 0, cash: 0 },
            outflow: { wechat: 0, alipay: 0, cash: 0 },
            balance: { wechat: 0, alipay: 0, cash: 0 },
            source: '手输',
            updatedAt: 0
          }
    const row: SalesDay = {
      ...base,
      dining: pick(it.dining, base.dining),
      lodging: pick(it.lodging, base.lodging),
      banquet: pick(it.banquet, base.banquet),
      discount: pick(it.discount, base.discount),
      hospitality: pick(it.hospitality, base.hospitality),
      feeOther: pick(it.feeOther, base.feeOther),
      inflow: it.inflow
        ? {
            wechat: pick(it.inflow.wechat, base.inflow.wechat),
            alipay: pick(it.inflow.alipay, base.inflow.alipay),
            cash: pick(it.inflow.cash, base.inflow.cash)
          }
        : base.inflow,
      outflow: it.outflow
        ? {
            wechat: pick(it.outflow.wechat, base.outflow.wechat),
            alipay: pick(it.outflow.alipay, base.outflow.alipay),
            cash: pick(it.outflow.cash, base.outflow.cash)
          }
        : base.outflow,
      balance: it.balance
        ? {
            wechat: pick(it.balance.wechat, base.balance.wechat),
            alipay: pick(it.balance.alipay, base.balance.alipay),
            cash: pick(it.balance.cash, base.balance.cash)
          }
        : base.balance,
      source: '手输',
      updatedAt: Date.now()
    }
    if (idx >= 0) data.sales[idx] = row
    else data.sales.push(row)
    saved++
  }

  data.sales.sort((a, b) => a.date.localeCompare(b.date))
  await writeLedger(data)
  void logInfo('ledger', `saveSales ${saved} 天`)
  return saved
}

/* ------------------------- 进货录入（3.1-M3 第二块） ------------------------- */

export interface PurchaseInput {
  /** 有 id 就是改这笔，没有就是新增 */
  id?: string
  date: string
  kind: PayKind
  supplier: string
  /** 进货入账金额（成本口径） */
  amount?: number
  /** 当日结算（应付口径） */
  settle?: number
  note?: string
  /** 商品名，不传沿用原值；传空串就是清掉 */
  product?: string
  /** 商品小类，跟着商品走；不传沿用原值 */
  subKind?: string
  /** 不传就沿用原来源；新增时默认「手输」。改备注时传原值，免得把导入记录标成手输 */
  source?: '手输' | '导入'
}

/** 新增或修改一笔进货。返回落盘后的记录。 */
export async function upsertPurchase(input: PurchaseInput): Promise<PurchaseItem> {
  const [row] = await upsertPurchaseBatch([input])
  return row
}

/** 批量新增/修改进货，一次落盘。解析一句话拆出多笔时用这个。 */
export async function upsertPurchaseBatch(inputs: PurchaseInput[]): Promise<PurchaseItem[]> {
  const data = await readLedger()
  const pick = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? round2(v) : 0)
  const out: PurchaseItem[] = []

  for (const input of inputs) {
    const idx = input.id ? data.purchases.findIndex((p) => p.id === input.id) : -1
    const base: PurchaseItem =
      idx >= 0
        ? data.purchases[idx]
        : {
            id: `p-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            date: input.date,
            kind: input.kind,
            supplier: input.supplier,
            amount: 0,
            settle: 0,
            source: '手输',
            updatedAt: 0
          }

    const row: PurchaseItem = {
      ...base,
      date: input.date || base.date,
      kind: input.kind || base.kind,
      supplier: (input.supplier || base.supplier).trim(),
      amount: pick(input.amount),
      settle: pick(input.settle),
      note: input.note ?? base.note,
      product: input.product !== undefined ? input.product.trim() || undefined : base.product,
      subKind: input.subKind !== undefined ? input.subKind.trim() || undefined : base.subKind,
      source: input.source ?? (idx >= 0 ? base.source : '手输'),
      updatedAt: Date.now()
    }

    if (idx >= 0) data.purchases[idx] = row
    else data.purchases.push(row)
    out.push(row)
  }

  data.purchases.sort((a, b) => a.date.localeCompare(b.date))
  await writeLedger(data)
  void logInfo('ledger', `savePurchase ${out.length} 笔`)
  return out
}

export async function deletePurchase(id: string): Promise<boolean> {
  const data = await readLedger()
  const before = data.purchases.length
  data.purchases = data.purchases.filter((p) => p.id !== id)
  if (data.purchases.length === before) return false
  await writeLedger(data)
  void logInfo('ledger', `deletePurchase ${id}`)
  return true
}

/** 录入工作区里「支出 李强100」拆出来的追加笔：同一天同一供货商累加，不覆盖已有进货 */
export interface PurchaseAppend {
  date: string
  kind: PayKind
  supplier: string
  amount?: number
  settle?: number
  note?: string
}

export async function appendPurchases(items: PurchaseAppend[]): Promise<PurchaseItem[]> {
  const data = await readLedger()
  const out: PurchaseItem[] = []
  const pick = (v: number | undefined) => (typeof v === 'number' && Number.isFinite(v) ? round2(v) : 0)

  for (const it of items) {
    const name = (it.supplier || '').trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(it.date) || !name) continue
    const addAmount = pick(it.amount)
    const addSettle = pick(it.settle)
    if (addAmount === 0 && addSettle === 0) continue

    const idx = data.purchases.findIndex(
      (p) => p.date === it.date && p.kind === it.kind && p.supplier === name
    )
    if (idx >= 0) {
      const cur = data.purchases[idx]
      data.purchases[idx] = {
        ...cur,
        amount: round2(cur.amount + addAmount),
        settle: round2(cur.settle + addSettle),
        note: it.note ? `${cur.note ?? ''}${cur.note ? '；' : ''}${it.note}` : cur.note,
        updatedAt: Date.now()
      }
      out.push(data.purchases[idx])
    } else {
      const row: PurchaseItem = {
        id: `p-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        date: it.date,
        kind: it.kind,
        supplier: name,
        amount: addAmount,
        settle: addSettle,
        note: it.note,
        source: '手输',
        updatedAt: Date.now()
      }
      data.purchases.push(row)
      out.push(row)
    }
  }

  data.purchases.sort((a, b) => a.date.localeCompare(b.date))
  await writeLedger(data)
  void logInfo('ledger', `appendPurchase ${out.length} 笔`)
  return out
}

/** 贷款一笔：借入或还款。手输为主，不参与营收口径。 */
export interface LoanInput {
  id?: string
  date: string
  type: '借入' | '还款'
  lender: string
  amount?: number
  note?: string
}

export async function saveLoan(input: LoanInput): Promise<LoanItem> {
  const data = await readLedger()
  const idx = input.id ? data.loans.findIndex((l) => l.id === input.id) : -1
  const base: LoanItem =
    idx >= 0
      ? data.loans[idx]
      : {
          id: `l-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          date: input.date,
          type: input.type,
          lender: input.lender.trim(),
          amount: 0,
          updatedAt: 0
        }
  const row: LoanItem = {
    ...base,
    date: input.date || base.date,
    type: input.type || base.type,
    lender: (input.lender || base.lender).trim(),
    amount:
      typeof input.amount === 'number' && Number.isFinite(input.amount)
        ? round2(input.amount)
        : base.amount,
    note: input.note ?? base.note,
    updatedAt: Date.now()
  }
  if (idx >= 0) data.loans[idx] = row
  else data.loans.push(row)
  data.loans.sort((a, b) => a.date.localeCompare(b.date))
  await writeLedger(data)
  void logInfo('ledger', `saveLoan ${row.type} ${row.lender} ${row.amount}`)
  return row
}

export async function deleteLoan(id: string): Promise<boolean> {
  const data = await readLedger()
  const before = data.loans.length
  data.loans = data.loans.filter((l) => l.id !== id)
  if (data.loans.length === before) return false
  await writeLedger(data)
  return true
}

/** 手输的供货商名字集合，给下拉用（导入的也算，方便直接选） */
export async function listSuppliers(): Promise<string[]> {
  const data = await readLedger()
  const set = new Set<string>()
  data.purchases.forEach((p) => p.supplier && set.add(p.supplier))
  data.openings.forEach((o) => o.supplier && set.add(o.supplier))
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'))
}

/**
 * 存某个月的期初余额：月初那天三个账户各有多少。
 * 只给余额验算当起点，不进营收、不进成本。
 */
export async function saveBankOpening(month: string, money: Money3): Promise<Record<string, Money3>> {
  const data = await readLedger()
  const next: Record<string, Money3> = {
    ...data.bankOpenings,
    [month]: {
      wechat: round2(money.wechat ?? 0),
      alipay: round2(money.alipay ?? 0),
      cash: round2(money.cash ?? 0)
    }
  }
  await writeLedger({ ...data, bankOpenings: next })
  return next
}

export function registerLedgerIpc(): void {
  ipcMain.handle('ledger:get', () => readLedger())
  ipcMain.handle('ledger:summary', async () => summarize(await readLedger()))
  ipcMain.handle('ledger:payable', async () => payableBySupplier(await readLedger()))
  ipcMain.handle('ledger:reset', () => resetLedger())
  ipcMain.handle('ledger:dashboard', async () => {
    const d = buildDashboard(await readLedger())
    void logInfo(
      'ledger',
      `dashboard 本月营收=${d.monthRevenue.toFixed(2)} 食材酒水=${d.monthFoodCost.toFixed(2)} 毛利率=${(d.monthGrossRate * 100).toFixed(1)}% 余额=${d.balance.total.toFixed(2)} 应付=${d.payableTotal.toFixed(2)} 预警=${d.alerts.length}`
    )
    return d
  })
  ipcMain.handle('ledger:saveSales', async (_e, items: SalesInput[]) => {
    const list = Array.isArray(items) ? items : []
    const saved = await upsertSalesBatch(list)
    return { saved, dates: list.map((i) => i.date) }
  })
  ipcMain.handle('ledger:draft:save', (_e, draft: EntryDraft) => saveEntryDraft(draft))
  ipcMain.handle('ledger:draft:load', () => loadEntryDraft())
  ipcMain.handle('ledger:draft:clear', () => clearEntryDraft())
  ipcMain.handle('ledger:purchase:save', (_e, input: PurchaseInput) => upsertPurchase(input))
  ipcMain.handle('ledger:purchase:saveBatch', (_e, inputs: PurchaseInput[]) =>
    upsertPurchaseBatch(Array.isArray(inputs) ? inputs : [])
  )
  ipcMain.handle('ledger:purchase:delete', (_e, id: string) => deletePurchase(id))
  ipcMain.handle('ledger:purchase:append', (_e, inputs: PurchaseAppend[]) =>
    appendPurchases(Array.isArray(inputs) ? inputs : [])
  )
  ipcMain.handle('ledger:suppliers', () => listSuppliers())
  ipcMain.handle('ledger:loan:save', (_e, input: LoanInput) => saveLoan(input))
  ipcMain.handle('ledger:loan:delete', (_e, id: string) => deleteLoan(id))
  ipcMain.handle('ledger:opening:save', (_e, month: string, money: Money3) =>
    saveBankOpening(month, money)
  )
}

/* ---------------------------- 首页看板（3.1-M2） ---------------------------- */

export interface DashboardAlert {
  level: 'danger' | 'warn'
  title: string
  detail: string
}

export interface DaySnapshot {
  date: string
  /** 营业收入 = 餐饮 + 住宿 + 婚宴 */
  revenue: number
  /** 真买菜买酒的钱 */
  foodCost: number
  /** 期间费用：消耗 + 工资 + 餐具 */
  expense: number
  /** 三账户资金流出，含账户互转和还贷，不等于成本 */
  outflow: number
}

export interface DashboardData {
  today: string
  hasToday: boolean
  /** 今天的快照（没录则全 0） */
  todaySnapshot: DaySnapshot
  lastDate: string
  /** 最后一天有效数据快照；今天没录时首页大卡显示这个 */
  lastSnapshot: DaySnapshot | null
  /** 距最后一个有数据的日子过了几天（0 = 今天有数据） */
  idleDays: number
  balance: { wechat: number; alipay: number; cash: number; total: number }
  balanceDate: string
  month: string
  monthRevenue: number
  /** 直接成本：食材 + 酒水 */
  monthFoodCost: number
  /** 期间费用：消耗 + 工资 + 餐具 */
  monthExpense: number
  monthPurchase: number
  /** (营收 - 食材成本) / 营收，按进货口径估算 */
  monthGrossRate: number
  payableTotal: number
  avgDailyOutflow: number
  alerts: DashboardAlert[]
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function dateStr(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 距今天过了几天（按自然日差，不受时区小数影响） */
function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`)
  const b = Date.parse(`${to}T00:00:00Z`)
  if (Number.isNaN(a) || Number.isNaN(b)) return 0
  return Math.max(0, Math.round((b - a) / 86400000))
}

/** 毛利率警戒线：低于 50% 提醒，低于 30% 告警 */
const GROSS_WARN = 0.5
const GROSS_DANGER = 0.3

export function buildDashboard(data: LedgerData, now = new Date()): DashboardData {
  const today = dateStr(now)
  const month = today.slice(0, 7)

  const sales = [...data.sales].sort((a, b) => a.date.localeCompare(b.date))
  const last = sales[sales.length - 1]
  const lastDate = last?.date ?? ''

  const todaySale = data.sales.find((s) => s.date === today)

  /** 某一天的口径快照：营收只认营业收入，foodCost 只认真食材酒水，费用另算 */
  const daySnapshot = (date: string): DaySnapshot => {
    const s = data.sales.find((x) => x.date === date)
    let foodCost = 0
    let expense = 0
    for (const p of data.purchases) {
      if (p.date !== date) continue
      if (p.kind === '食材' || p.kind === '酒水') foodCost += p.amount
      else if (p.kind === '工资') expense += p.amount > 0 ? p.amount : p.settle
      else expense += p.amount
    }
    return {
      date,
      revenue: round2(s ? s.dining + s.lodging + s.banquet : 0),
      foodCost: round2(foodCost),
      expense: round2(expense),
      outflow: round2(s ? s.outflow.wechat + s.outflow.alipay + s.outflow.cash : 0)
    }
  }

  const lastBalance = last?.balance ?? { wechat: 0, alipay: 0, cash: 0 }
  const balance = {
    wechat: round2(lastBalance.wechat),
    alipay: round2(lastBalance.alipay),
    cash: round2(lastBalance.cash),
    total: round2(lastBalance.wechat + lastBalance.alipay + lastBalance.cash)
  }

  const monthSales = data.sales.filter((s) => s.date.startsWith(month))
  const monthRevenue = monthSales.reduce((n, s) => n + s.dining + s.lodging + s.banquet, 0)

  const monthPurchases = data.purchases.filter((p) => p.date.startsWith(month))
  let monthFoodCost = 0
  let monthExpense = 0
  let monthPurchase = 0
  for (const p of monthPurchases) {
    monthPurchase += p.amount
    if (p.kind === '食材' || p.kind === '酒水') {
      monthFoodCost += p.amount
    } else if (p.kind === '工资') {
      // 工资表只填「实发」列（settle），没有应发时按实发算当月人工
      monthExpense += p.amount > 0 ? p.amount : p.settle
    } else {
      monthExpense += p.amount
    }
  }

  const grossRate = monthRevenue > 0 ? (monthRevenue - monthFoodCost) / monthRevenue : 0

  // 近 7 个有数据的日子，平均每天资金流出
  const recent = sales.slice(-7)
  const avgDailyOutflow =
    recent.length > 0
      ? recent.reduce((n, s) => n + s.outflow.wechat + s.outflow.alipay + s.outflow.cash, 0) /
        recent.length
      : 0

  let openingTotal = 0
  for (const o of data.openings) openingTotal += o.amount
  let purAll = 0
  let setAll = 0
  for (const p of data.purchases) {
    purAll += p.amount
    setAll += p.settle
  }
  const payableTotal = round2(openingTotal + purAll - setAll)

  const alerts: DashboardAlert[] = []
  const idleDays = lastDate ? daysBetween(lastDate, today) : 0

  if (!lastDate) {
    alerts.push({
      level: 'warn',
      title: '账本还是空的',
      detail: '去「账本」导入收入表和支出表，这里就有数了。'
    })
  } else if (idleDays >= 2) {
    alerts.push({
      level: 'warn',
      title: `已经 ${idleDays} 天没录数据了`,
      detail: `最后一条是 ${lastDate}，今天的数和余额都不准。`
    })
  }

  if (avgDailyOutflow > 0 && balance.total < avgDailyOutflow) {
    alerts.push({
      level: 'danger',
      title: `账户余额撑不过一天`,
      detail: `余额 ¥${balance.total.toFixed(2)}，近 7 天日均支出 ¥${avgDailyOutflow.toFixed(
        2
      )}（截至 ${lastDate}）。`
    })
  } else if (avgDailyOutflow > 0 && balance.total < avgDailyOutflow * 3) {
    alerts.push({
      level: 'warn',
      title: `账户余额偏紧`,
      detail: `余额 ¥${balance.total.toFixed(2)}，不到 3 天的日均支出（¥${(
        avgDailyOutflow * 3
      ).toFixed(2)}）。`
    })
  }

  if (monthRevenue > 0) {
    if (grossRate < GROSS_DANGER) {
      alerts.push({
        level: 'danger',
        title: `本月毛利率只有 ${(grossRate * 100).toFixed(1)}%`,
        detail: `营收 ¥${monthRevenue.toFixed(2)}，食材+酒水 ¥${monthFoodCost.toFixed(
          2
        )}。低于 30% 要查采购价和出品损耗。`
      })
    } else if (grossRate < GROSS_WARN) {
      alerts.push({
        level: 'warn',
        title: `本月毛利率 ${(grossRate * 100).toFixed(1)}% 偏低`,
        detail: `餐饮正常在 50% 以上。营收 ¥${monthRevenue.toFixed(
          2
        )}，食材+酒水 ¥${monthFoodCost.toFixed(2)}。`
      })
    }
  }

  return {
    today,
    hasToday: Boolean(todaySale),
    todaySnapshot: daySnapshot(today),
    lastDate,
    lastSnapshot: last ? daySnapshot(last.date) : null,
    idleDays,
    balance,
    balanceDate: lastDate,
    month,
    monthRevenue: round2(monthRevenue),
    monthFoodCost: round2(monthFoodCost),
    monthExpense: round2(monthExpense),
    monthPurchase: round2(monthPurchase),
    monthGrossRate: Math.round(grossRate * 10000) / 10000,
    payableTotal,
    avgDailyOutflow: round2(avgDailyOutflow),
    alerts
  }
}