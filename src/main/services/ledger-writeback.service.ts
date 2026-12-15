import { ipcMain, dialog } from 'electron'
import ExcelJS from 'exceljs'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { resolveDbDir } from './paths'
import { writeJsonAtomic } from './fs-safe'
import { logInfo, reportError } from './logger.service'
import { readLedger, type SalesDay } from './ledger.service'
import { getActiveProjectFolder } from './db.service'

/**
 * 收入表写回（3.1-M3）
 *
 * 只写这 8 列，其它列一律不动 —— 他手填的进账 / 支出 / 备注不能被覆盖：
 *   15 餐饮 / 16 住宿 / 17 婚宴大厅
 *   19 优惠赠送抹零 / 20 宴请招待
 *   10 微信余额 / 11 支付宝余额 / 12 现金余额
 * 公式列（5 / 9 / 13 / 18）不写，让它自己算。
 *
 * 三道保险：
 * 1. 写之前把原件复制到「同目录\备份\」，文件名带时间戳；
 * 2. 新内容先写到临时文件，成功了再 rename 覆盖，中途失败原件不动；
 * 3. 打开即重算（fullCalcOnLoad），防止看到旧的公式缓存值。
 */

export interface WritebackConfig {
  incomeFile: string
  /** 支出统计表，进货写回用 */
  expenseFile: string
  enabled: boolean
}

export interface WritebackResult {
  ok: boolean
  file?: string
  backup?: string
  rows?: number
  missing?: string[]
  error?: string
}

/** 手动写回前的比对结果：一格一条，old=表里现值，next=软件值 */
export interface WritebackDiff {
  date: string
  row: number
  col: number
  label: string
  old: string
  next: number
}

export interface WritebackPreview {
  ok: boolean
  file?: string
  days?: number
  diffs?: WritebackDiff[]
  missing?: string[]
  error?: string
}

const DEFAULT_CONFIG: WritebackConfig = { incomeFile: '', expenseFile: '', enabled: true }

/** 收入表里要写的列（1-based） */
const COL = {
  inWechat: 2,
  inAlipay: 3,
  inCash: 4,
  inflowTotal: 5,
  outWechat: 6,
  outAlipay: 7,
  outCash: 8,
  outflowTotal: 9,
  balanceWechat: 10,
  balanceAlipay: 11,
  balanceCash: 12,
  balanceTotal: 13,
  dining: 15,
  lodging: 16,
  banquet: 17,
  revenueTotal: 18,
  discount: 19,
  hospitality: 20
} as const

async function configPath(): Promise<string> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  return join(dir, 'writeback.json')
}

export async function readWritebackConfig(): Promise<WritebackConfig> {
  const file = await configPath()
  if (!existsSync(file)) return { ...DEFAULT_CONFIG }
  try {
    const raw = await fs.readFile(file, 'utf-8')
    const c = JSON.parse(raw) as Partial<WritebackConfig>
    return {
      incomeFile: typeof c.incomeFile === 'string' ? c.incomeFile : '',
      expenseFile: typeof c.expenseFile === 'string' ? c.expenseFile : '',
      enabled: c.enabled !== false
    }
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

export async function saveWritebackConfig(
  patch: Partial<WritebackConfig>
): Promise<WritebackConfig> {
  const next = { ...(await readWritebackConfig()), ...patch }
  await writeJsonAtomic(await configPath(), next)
  return next
}

function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(
    d.getMinutes()
  )}${p(d.getSeconds())}`
}

/** 单元格里的日期 → YYYY-MM-DD；认不出来就返回空串（不猜） */
function cellDate(v: ExcelJS.CellValue): string {
  if (v instanceof Date) {
    const y = v.getUTCFullYear()
    const m = String(v.getUTCMonth() + 1).padStart(2, '0')
    const d = String(v.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  if (typeof v === 'string') {
    const m = v.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/)
    if (m) {
      return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`
    }
  }
  return ''
}

/** 金额写进表：0 写成空，避免满屏 0；余额类单独处理，0 也要写 */
function numOrNull(n: number): number | null {
  return Number.isFinite(n) && n !== 0 ? Math.round(n * 100) / 100 : null
}

function numOrZero(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

/**
 * 往格子里写数。原来是个公式、算出来的结果跟新值一样，就不动它 ——
 * 他表里不少格是手写的「400+190+135」这种算式，值没变就留着。
 */
function writeNumberCell(cell: ExcelJS.Cell, value: number, blankZero = true): void {
  const old = cell.value
  const isFormula =
    old !== null && typeof old === 'object' && ('formula' in old || 'sharedFormula' in old)
  if (isFormula) {
    const res = 'result' in old ? old.result : null
    if (typeof res === 'number' && Math.abs(res - value) < 0.005) return
  }
  cell.value = blankZero ? numOrNull(value) : numOrZero(value)
}

/** 样式对象深拷一份，避免两行共用同一个引用 */
function cloneStyle(style: Partial<ExcelJS.Style>): Partial<ExcelJS.Style> {
  return JSON.parse(JSON.stringify(style)) as Partial<ExcelJS.Style>
}

/** 要写哪 14 列，以及表头叫法 */
const COL_LABEL: Array<[number, string]> = [
  [COL.inWechat, '微信进账'],
  [COL.inAlipay, '支付宝进账'],
  [COL.inCash, '现金进账'],
  [COL.outWechat, '微信支出'],
  [COL.outAlipay, '支付宝支出'],
  [COL.outCash, '现金支出'],
  [COL.balanceWechat, '微信余额'],
  [COL.balanceAlipay, '支付宝余额'],
  [COL.balanceCash, '现金余额'],
  [COL.dining, '餐饮'],
  [COL.lodging, '住宿'],
  [COL.banquet, '婚宴大厅'],
  [COL.discount, '优惠赠送抹零'],
  [COL.hospitality, '宴请招待']
]

function valOf(s: SalesDay, col: number): number {
  switch (col) {
    case COL.inWechat:
      return s.inflow?.wechat ?? 0
    case COL.inAlipay:
      return s.inflow?.alipay ?? 0
    case COL.inCash:
      return s.inflow?.cash ?? 0
    case COL.outWechat:
      return s.outflow?.wechat ?? 0
    case COL.outAlipay:
      return s.outflow?.alipay ?? 0
    case COL.outCash:
      return s.outflow?.cash ?? 0
    case COL.balanceWechat:
      return s.balance?.wechat ?? 0
    case COL.balanceAlipay:
      return s.balance?.alipay ?? 0
    case COL.balanceCash:
      return s.balance?.cash ?? 0
    case COL.dining:
      return s.dining ?? 0
    case COL.lodging:
      return s.lodging ?? 0
    case COL.banquet:
      return s.banquet ?? 0
    case COL.discount:
      return s.discount ?? 0
    case COL.hospitality:
      return s.hospitality ?? 0
    default:
      return 0
  }
}

/** ExcelJS 单元格的数值：普通数字 / 公式结果 / 数字字符串；空或公式无缓存的返回 null */
function cellNumOf(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (v && typeof v === 'object') {
    const r = (v as { result?: unknown }).result
    if (typeof r === 'number') return r
    return null
  }
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return null
}

/**
 * 手动写回的比对：只读不改。
 * 把「表里现在是多少」和「软件这边是多少」逐格摆出来，人看过再决定写不写。
 */
export async function writebackIncomePreview(
  days: SalesDay[],
  onlyDates?: string[]
): Promise<WritebackPreview> {
  const targets =
    onlyDates && onlyDates.length > 0 ? days.filter((d) => onlyDates.includes(d.date)) : days
  const cfg = await readWritebackConfig()
  if (!cfg.incomeFile) return { ok: false, error: '还没指定收入表' }
  if (!existsSync(cfg.incomeFile)) {
    return { ok: false, error: `找不到收入表：${cfg.incomeFile}` }
  }
  try {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(cfg.incomeFile)
    const ws = wb.getWorksheet('Sheet1') ?? wb.worksheets[0]
    if (!ws) return { ok: false, error: '收入表里找不到 Sheet1' }

    const rowOf = new Map<string, number>()
    ws.eachRow((row, rowNumber) => {
      if (rowNumber < 4) return
      const d = cellDate(row.getCell(1).value)
      if (d) rowOf.set(d, rowNumber)
    })
    const rowForDate = (date: string): number | null => {
      const hit = rowOf.get(date)
      if (hit) return hit
      const d = Number(date.slice(8, 10))
      if (!d) return null
      const guess = 3 + d
      const a = ws.getCell(guess, 1).value
      return a === null || a === undefined ? guess : null
    }

    const diffs: WritebackDiff[] = []
    const missing: string[] = []
    let daysCount = 0
    for (const s of targets) {
      const r = rowForDate(s.date)
      if (!r) {
        missing.push(s.date)
        continue
      }
      daysCount++
      for (const [col, label] of COL_LABEL) {
        const cur = cellNumOf(ws.getCell(r, col).value)
        const next = Math.round(valOf(s, col) * 100) / 100
        if (cur === null && next === 0) continue
        if (cur !== null && Math.abs(cur - next) <= 0.005) continue
        diffs.push({ date: s.date, row: r, col, label, old: cur === null ? '' : String(cur), next })
      }
    }
    return { ok: true, file: cfg.incomeFile, days: daysCount, diffs, missing }
  } catch (err) {
    void reportError('ledger-writeback-preview', err)
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      error: /EBUSY|EPERM|EACCES/i.test(msg) ? '收入表正被 WPS / Excel 打开，先关掉' : msg
    }
  }
}

export async function writebackIncome(
  days: SalesDay[],
  onlyDates?: string[]
): Promise<WritebackResult> {
  /** 只写指定日期，没指定的不碰 —— 防止把别天手填的流水冲掉 */
  const targets =
    onlyDates && onlyDates.length > 0 ? days.filter((d) => onlyDates.includes(d.date)) : days
  const cfg = await readWritebackConfig()
  // 3.1-M4b：写回已改成纯手动（点「写入收入表」才执行），enabled 开关不再拦人
  if (!cfg.incomeFile) return { ok: false, error: '还没指定收入表，先去账本页导入一次收入表' }
  if (!existsSync(cfg.incomeFile)) {
    return { ok: false, error: `找不到收入表：${cfg.incomeFile}` }
  }

  const file = cfg.incomeFile
  const dir = dirname(file)
  const bare = basename(file, '.xlsx')
  const backupDir = join(dir, '备份')

  try {
    // 1. 备份原件
    await fs.mkdir(backupDir, { recursive: true })
    const backup = join(backupDir, `${bare}-${stamp()}.xlsx`)
    await fs.copyFile(file, backup)

    // 2. 读表
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(file)
    const ws = wb.getWorksheet('Sheet1') ?? wb.worksheets[0]
    if (!ws) return { ok: false, error: '收入表里找不到 Sheet1' }

    // 表头自检：第 2 行第 1 列必须是「日期」，否则不写（怕换了模板写错列）
    const head = ws.getCell(2, 1).value
    if (String(head ?? '').trim() !== '日期') {
      return { ok: false, error: `表头对不上：第 2 行第 1 列是「${String(head)}」，应该是「日期」` }
    }

    // 3. 建 日期 → 行号 索引
    const rowOf = new Map<string, number>()
    ws.eachRow((row, rowNumber) => {
      if (rowNumber < 4) return
      const d = cellDate(row.getCell(1).value)
      if (d) rowOf.set(d, rowNumber)
    })

    // 这天的行号：表里登记过就用登记的；没登记的空行按「第 4 行 = 1 号」推算
    const rowForDate = (date: string): number | null => {
      const hit = rowOf.get(date)
      if (hit) return hit
      const d = Number(date.slice(8, 10))
      if (!d) return null
      const guess = 3 + d
      const a = ws.getCell(guess, 1).value
      return a === null || a === undefined ? guess : null
    }

    // 4. 写值
    let rows = 0
    const missing: string[] = []
    for (const s of targets) {
      const r = rowForDate(s.date)
      if (!r) {
        missing.push(s.date)
        continue
      }

      const aCell = ws.getCell(r, 1)
      const isBlank = aCell.value === null || aCell.value === undefined

      // 空行先套上一行的格式，别写出光秃秃的一行
      if (isBlank) {
        const prev = ws.getRow(r - 1)
        for (let c = 1; c <= 21; c++) {
          const src = prev.getCell(c)
          const dst = ws.getCell(r, c)
          if (src.style) dst.style = cloneStyle(src.style)
          if (src.numFmt) dst.numFmt = src.numFmt
        }
        ws.getRow(r).height = prev.height
        aCell.value = new Date(`${s.date}T00:00:00Z`)
        ws.getCell(r, COL.inflowTotal).value = {
          formula: `B${r}+C${r}+D${r}`,
          result: 0
        }
        ws.getCell(r, COL.outflowTotal).value = {
          formula: `F${r}+G${r}+H${r}`,
          result: 0
        }
      }

      ws.getCell(r, COL.dining).value = numOrNull(s.dining)
      ws.getCell(r, COL.lodging).value = numOrNull(s.lodging)
      ws.getCell(r, COL.banquet).value = numOrNull(s.banquet)
      ws.getCell(r, COL.discount).value = numOrNull(s.discount)
      ws.getCell(r, COL.hospitality).value = numOrNull(s.hospitality)

      writeNumberCell(ws.getCell(r, COL.inWechat), s.inflow.wechat)
      writeNumberCell(ws.getCell(r, COL.inAlipay), s.inflow.alipay)
      writeNumberCell(ws.getCell(r, COL.inCash), s.inflow.cash)
      writeNumberCell(ws.getCell(r, COL.outWechat), s.outflow.wechat)
      writeNumberCell(ws.getCell(r, COL.outAlipay), s.outflow.alipay)
      writeNumberCell(ws.getCell(r, COL.outCash), s.outflow.cash)

      writeNumberCell(ws.getCell(r, COL.balanceWechat), s.balance.wechat, false)
      writeNumberCell(ws.getCell(r, COL.balanceAlipay), s.balance.alipay, false)
      writeNumberCell(ws.getCell(r, COL.balanceCash), s.balance.cash, false)

      // 合计列：带公式 + 结果，改完能自己跟，不靠打开时重算
      ws.getCell(r, COL.balanceTotal).value = {
        formula: `J${r}+K${r}+L${r}`,
        result: numOrZero(s.balance.wechat + s.balance.alipay + s.balance.cash)
      }
      ws.getCell(r, COL.revenueTotal).value = {
        formula: `O${r}+P${r}+Q${r}`,
        result: numOrZero(s.dining + s.lodging + s.banquet)
      }

      rows++
    }

    if (rows === 0) {
      return {
        ok: false,
        backup,
        error: `表里没有对应日期（${missing.slice(0, 3).join('、')}${missing.length > 3 ? ' 等' : ''}）`
      }
    }

    // 5. 先写临时文件，成功后再换上去
    wb.calcProperties.fullCalcOnLoad = true
    const tmp = join(dir, `.${bare}.tmp-${Date.now()}.xlsx`)
    await wb.xlsx.writeFile(tmp)
    await fs.rename(tmp, file)

    void logInfo(
      'ledger',
      `writeback ${basename(file)} rows=${rows} missing=${missing.length} backup=${basename(backup)}`
    )
    return { ok: true, file, backup, rows, missing }
  } catch (err) {
    void reportError('ledger-writeback', err)
    const msg = err instanceof Error ? err.message : String(err)
    const hint = /EBUSY|EPERM|EACCES/i.test(msg)
      ? '文件正被 WPS / Excel 打开，先关掉再存'
      : msg
    return { ok: false, error: hint }
  }
}

export function registerLedgerWritebackIpc(): void {
  ipcMain.handle('ledger:writeback:config', () => readWritebackConfig())

  ipcMain.handle('ledger:writeback:pick', async (): Promise<WritebackConfig | { canceled: true }> => {
    const res = await dialog.showOpenDialog({
      title: '指定要同步的收入表',
      defaultPath: (await getActiveProjectFolder()) || undefined,
      properties: ['openFile'],
      filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
    })
    if (res.canceled || res.filePaths.length === 0) return { canceled: true }
    return saveWritebackConfig({ incomeFile: res.filePaths[0], enabled: true })
  })

  ipcMain.handle('ledger:writeback:set', (_e, patch: Partial<WritebackConfig>) =>
    saveWritebackConfig(patch)
  )

  ipcMain.handle('ledger:writeback:run', async (_e, dates?: string[]): Promise<WritebackResult> => {
    const data = await readLedger()
    return writebackIncome(data.sales, Array.isArray(dates) ? dates : undefined)
  })

  ipcMain.handle(
    'ledger:writeback:preview',
    async (_e, dates?: string[]): Promise<WritebackPreview> => {
      const data = await readLedger()
      return writebackIncomePreview(data.sales, Array.isArray(dates) ? dates : undefined)
    }
  )
}