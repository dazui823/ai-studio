import { ipcMain, dialog, BrowserWindow } from 'electron'
import { promises as fs, existsSync } from 'node:fs'
import { join, basename } from 'node:path'
import * as XLSXNS from 'xlsx'
import { resolveDbDir } from './paths'
import { writeJsonAtomic } from './fs-safe'
import { readLedger } from './ledger.service'
import { parseSummary, round2, type SalesLine } from './sales.calc'

/**
 * 销售看板（3.1-M10）
 *
 * 数据只有一个来源：收银机后台导出的「菜品综合统计」Excel。
 * 只收单日文件——区间汇总会污染日趋势，直接在导入时挡回去。
 *
 * 文件：<db>/sales.json，按营业日期存一天的账，同一天重导就覆盖。
 */

const XLSX = ((XLSXNS as unknown as { default?: typeof XLSXNS }).default ?? XLSXNS) as typeof XLSXNS

export interface SalesDay {
  /** YYYY-MM-DD，取文件里的营业日期 */
  date: string
  lines: SalesLine[]
  totalQty: number
  foodQty: number
  totalAmount: number
  totalIncome: number
  refundQty: number
  giftQty: number
  /** 导入的原始文件名，出问题时能回头找 */
  source: string
  importedAt: number
}

export interface SalesData {
  days: SalesDay[]
  updatedAt: number
}

export interface SalesView {
  days: SalesDay[]
  today: string
  /**
   * 账本里每天的「优惠/赠送/抹零」，按日期索引。
   * 跟收银机算出来的让利（折前 − 折后）是一回事的两本账，拿来对账。
   * 没有这个 key 就是账本那天没记。
   */
  ledgerDiscount: Record<string, number>
  /**
   * 账本里每天的营业收入合计（餐饮+住宿+婚宴），按日期索引。
   * 只用来判断「这天到底有没有营业」，好提醒哪天漏导了收银机报表。
   */
  ledgerRevenue: Record<string, number>
}

function today(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

async function dataPath(): Promise<string> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  return join(dir, 'sales.json')
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function normalize(raw: Partial<SalesData> | null | undefined): SalesData {
  const days: SalesDay[] = []
  for (const d of Array.isArray(raw?.days) ? raw.days : []) {
    if (!d || typeof d.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.date)) continue
    const lines: SalesLine[] = []
    for (const l of Array.isArray(d.lines) ? d.lines : []) {
      if (!l || typeof l.name !== 'string' || !l.name.trim()) continue
      lines.push({
        name: l.name.trim(),
        qty: num(l.qty),
        orderedQty: num(l.orderedQty),
        refundQty: num(l.refundQty),
        giftQty: num(l.giftQty),
        amount: num(l.amount),
        income: num(l.income),
        discount: num(l.discount),
        nonFood: Boolean(l.nonFood)
      })
    }
    days.push({
      date: d.date,
      lines,
      totalQty: num(d.totalQty),
      foodQty: num(d.foodQty),
      totalAmount: num(d.totalAmount),
      totalIncome: num(d.totalIncome),
      refundQty: num(d.refundQty),
      giftQty: num(d.giftQty),
      source: typeof d.source === 'string' ? d.source : '',
      importedAt: num(d.importedAt)
    })
  }
  return { days, updatedAt: num(raw?.updatedAt) }
}

async function readRaw(): Promise<SalesData> {
  const file = await dataPath()
  if (!existsSync(file)) return { days: [], updatedAt: 0 }
  try {
    const raw = await fs.readFile(file, 'utf-8')
    return normalize(JSON.parse(raw) as Partial<SalesData>)
  } catch {
    return { days: [], updatedAt: 0 }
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

async function writeRaw(data: SalesData): Promise<SalesData> {
  const file = await dataPath()
  const next: SalesData = { ...data, updatedAt: Date.now() }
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

export async function getSalesView(): Promise<SalesView> {
  const data = await readRaw()
  const ledger = await readLedger()
  const ledgerDiscount: Record<string, number> = {}
  const ledgerRevenue: Record<string, number> = {}
  for (const s of ledger.sales) {
    if (typeof s.date !== 'string' || !s.date) continue
    ledgerDiscount[s.date] = num(s.discount)
    ledgerRevenue[s.date] = round2(num(s.dining) + num(s.lodging) + num(s.banquet))
  }
  return {
    days: data.days.slice().sort((a, b) => b.date.localeCompare(a.date)),
    today: today(),
    ledgerDiscount,
    ledgerRevenue
  }
}

/** 把一份收银机报表吃进库里，同一天覆盖 */
export function importSalesFile(filePath: string): Promise<SalesView> {
  return queued(async () => {
    const wb = XLSX.readFile(filePath)
    const sheetName = wb.SheetNames[0]
    if (!sheetName) throw new Error('这个 Excel 里没有工作表')
    const ws = wb.Sheets[sheetName]
    if (!ws) throw new Error('第一个工作表是空的')
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: '' })

    const parsed = parseSummary(rows as unknown[][])
    if (!parsed.ok || !parsed.data) throw new Error(parsed.error || '解析失败')

    const p = parsed.data
    if (p.isRange) {
      throw new Error(
        `这是 ${p.date} 到 ${p.dateEnd} 的合计，不是一天的账。去收银机把营业日期选成单日（比如 12/14 到 12/14）重新导出。`
      )
    }

    const data = await readRaw()
    const day: SalesDay = {
      date: p.date,
      lines: p.lines,
      totalQty: p.totalQty,
      foodQty: p.foodQty,
      totalAmount: p.totalAmount,
      totalIncome: p.totalIncome,
      refundQty: p.refundQty,
      giftQty: p.giftQty,
      source: basename(filePath),
      importedAt: Date.now()
    }

    // 同一天重导：整条换掉，不叠加
    const days = data.days.filter((d) => d.date !== day.date)
    days.push(day)
    await writeRaw({ ...data, days })

    return await getSalesView()
  })
}

export async function pickAndImportSales(win: BrowserWindow | null): Promise<SalesView | null> {
  const opts: Electron.OpenDialogOptions = {
    title: '选收银机导出的「菜品综合统计」单日报表',
    properties: ['openFile'],
    filters: [{ name: 'Excel 报表', extensions: ['xlsx', 'xls'] }]
  }
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (res.canceled || res.filePaths.length === 0) return null
  return await importSalesFile(res.filePaths[0])
}

export function deleteSalesDay(date: string): Promise<SalesView> {
  return queued(async () => {
    const data = await readRaw()
    await writeRaw({ ...data, days: data.days.filter((d) => d.date !== date) })
    return await getSalesView()
  })
}

export function registerSalesIpc(): void {
  ipcMain.handle('sales:view', async () => getSalesView())
  ipcMain.handle('sales:import', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    return await pickAndImportSales(win)
  })
  ipcMain.handle('sales:delete', async (_e, date: string) => deleteSalesDay(date))
}