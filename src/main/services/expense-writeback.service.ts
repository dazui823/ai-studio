import { ipcMain, dialog } from 'electron'
import JSZip from 'jszip'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { logInfo, reportError } from './logger.service'
import { readLedger } from './ledger.service'
import { readWritebackConfig, saveWritebackConfig } from './ledger-writeback.service'

/**
 * 支出表写回（3.1-M4a）
 *
 * 为什么不走 exceljs：支出表 7 个 sheet、每行十几个公式、大量合并单元格。
 * exceljs 走「读进内存 → 整本重写」，收入表试过，文件 16,028 → 12,029 字节、
 * styles.xml 30,442 → 10,262、丢了 docProps/custom.xml。支出表公式更密，
 * 整体重写等于把表拆了重装。
 *
 * 这里改成「只改 XML 的那一格」：解压 → 动目标 <c> 的 <v> → 重新打包。
 * 公式、样式、合并、列宽、其它 sheet 全部原样，文件结构不变。
 *
 * 稳妥三条：
 * 1. 写前把原件复制到「同目录\备份\」，带时间戳；
 * 2. 新文件先写临时文件，成功再 rename，中途失败原件不动；
 * 3. 格子原来有数 → 不自己决定，交给上层弹窗问人。
 */

/** 一个供货商在表里的位置：金额列（进货）+ 相邻的文字「结算」列 */
export interface ExpenseColumn {
  sheet: string
  supplier: string
  /** 1-based，进货金额写这一列 */
  amountCol: number
  /** 1-based，相邻那列，第 3 行是文字「结算」 */
  settleCol: number
}

/** 预览里的一格 */
export interface ExpenseCell {
  ref: string
  sheet: string
  supplier: string
  date: string
  /** 表里原来的显示值，空串表示空格子 */
  old: string
  /** 原来是公式，这格不许写 */
  formula?: string
  /** 软件这边要写的值 */
  next: number
  /** 原来就有数且跟新值不一样 */
  conflict: boolean
}

export interface ExpensePreview {
  ok: boolean
  file?: string
  /** 参与了比对的进货笔数 */
  rows?: number
  cells?: ExpenseCell[]
  conflictCount?: number
  /** 表里找不到的供货商，这些不会写 */
  unknown?: string[]
  error?: string
}

export interface ExpenseDecision {
  sheet: string
  ref: string
  /** null = 保留表里原值，不写 */
  next: number | null
}

export interface ExpenseCommitResult {
  ok: boolean
  file?: string
  backup?: string
  written?: number
  kept?: number
  error?: string
}

/* ---------- 小工具 ---------- */

function stamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(
    d.getMinutes()
  )}${p(d.getSeconds())}`
}

function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&')
}

function colToLetter(n: number): string {
  let s = ''
  let x = n
  while (x > 0) {
    const r = (x - 1) % 26
    s = String.fromCharCode(65 + r) + s
    x = Math.floor((x - 1) / 26)
  }
  return s
}

function letterToCol(s: string): number {
  let n = 0
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

/** Excel 日期序列号 → YYYY-MM-DD（1900 系统，基准 1899-12-30） */
function serialToDate(n: number): string {
  const ms = Date.UTC(1899, 11, 30) + Math.round(n) * 86400000
  const d = new Date(ms)
  const p = (x: number) => String(x).padStart(2, '0')
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
}

function num(v: string): number | null {
  if (v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/* ---------- 解析工作簿 ---------- */

interface SharedStrings {
  list: string[]
}

function parseSharedStrings(xml: string): SharedStrings {
  const list: string[] = []
  const re = /<si>([\s\S]*?)<\/si>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    const inner = m[1]
    const parts: string[] = []
    const tre = /<t[^>]*>([\s\S]*?)<\/t>/g
    let tm: RegExpExecArray | null
    while ((tm = tre.exec(inner))) parts.push(tm[1])
    list.push(decodeXml(parts.join('')))
  }
  return { list }
}

interface SheetMeta {
  name: string
  path: string
}

/** workbook.xml + rels → sheet 名与 XML 文件路径 */
async function listSheets(zip: JSZip): Promise<SheetMeta[]> {
  const wbFile = zip.file('xl/workbook.xml')
  const relFile = zip.file('xl/_rels/workbook.xml.rels')
  if (!wbFile || !relFile) throw new Error('不是标准的 xlsx：找不到 workbook.xml')
  const wb = await wbFile.async('string')
  const rels = await relFile.async('string')

  const relMap = new Map<string, string>()
  const rre = /<Relationship\b[^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"/g
  let rm: RegExpExecArray | null
  while ((rm = rre.exec(rels))) relMap.set(rm[1], decodeXml(rm[2]))

  const out: SheetMeta[] = []
  const sre = /<sheet\b[^>]*?name="([^"]+)"[^>]*?r:id="([^"]+)"/g
  let sm: RegExpExecArray | null
  while ((sm = sre.exec(wb))) {
    const target = relMap.get(sm[2])
    if (!target) continue
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
    out.push({ name: decodeXml(sm[1]), path })
  }
  return out
}

/** 取某个 row 里所有 cell：列号 → {raw, text, formula} */
interface RawCell {
  attrs: string
  raw: string
  text: string
  formula: string
  isShared: boolean
}

function cellsOfRow(xml: string, rowNum: number, shared: SharedStrings): Map<number, RawCell> {
  const map = new Map<number, RawCell>()
  const rowRe = new RegExp(`<row r="${rowNum}"[^>]*?>(<[\\s\\S]*?)</row>`)
  const rm = rowRe.exec(xml)
  if (!rm) return map
  const inner = rm[1]
  const cre = /<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
  let cm: RegExpExecArray | null
  while ((cm = cre.exec(inner))) {
    const col = letterToCol(cm[1])
    const attrs = cm[2] ?? ''
    const body = cm[3] ?? ''
    const vMatch = /<v>([\s\S]*?)<\/v>/.exec(body)
    const fMatch = /<f[^>]*>([\s\S]*?)<\/f>/.exec(body)
    const isShared = /\st="s"/.test(attrs)
    const rawV = vMatch ? vMatch[1] : ''
    let text = ''
    if (rawV !== '') {
      if (isShared) {
        const idx = Number(rawV)
        text = Number.isFinite(idx) ? (shared.list[idx] ?? '') : ''
      } else {
        text = decodeXml(rawV)
      }
    }
    map.set(col, {
      attrs,
      raw: rawV,
      text,
      formula: fMatch ? decodeXml(fMatch[1]) : '',
      isShared
    })
  }
  return map
}

/** 从第 2 行读供货商列；第 3 行确认偶数列是「结算」 */
function readColumns(
  sheetName: string,
  xml: string,
  shared: SharedStrings
): ExpenseColumn[] {
  const head = cellsOfRow(xml, 2, shared)
  const third = cellsOfRow(xml, 3, shared)
  const SKIP = new Set(['日期', '当日合计', '当月累计', '总计', '结算', ''])
  const cols: ExpenseColumn[] = []

  for (const [col, cell] of Array.from(head.entries()).sort((a, b) => a[0] - b[0])) {
    const name = cell.text.trim()
    if (SKIP.has(name)) continue
    // 合并单元格只有左上角有值，所以这里拿到的都是主列
    const settleCol = col + 1
    const tag = third.get(settleCol)
    // 第 3 行对应位置应该是文字「结算」，不符就不认，宁可漏也不写错
    if (!tag || tag.text.trim() !== '结算') continue
    cols.push({ sheet: sheetName, supplier: name, amountCol: col, settleCol })
  }
  return cols
}

/** A 列日期 → 行号 */
function readDateRows(xml: string, shared: SharedStrings): Map<string, number> {
  const out = new Map<string, number>()
  const rowRe = /<row r="(\d+)"[^>]*?>([\s\S]*?)<\/row>/g
  let rm: RegExpExecArray | null
  while ((rm = rowRe.exec(xml))) {
    const rn = Number(rm[1])
    if (rn < 4) continue
    const aMatch = /<c r="A\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/.exec(rm[2])
    if (!aMatch) continue
    const body = aMatch[2] ?? ''
    const vm = /<v>([\s\S]*?)<\/v>/.exec(body)
    if (!vm) continue
    const n = Number(vm[1])
    if (Number.isFinite(n) && n > 20000 && n < 80000) {
      out.set(serialToDate(n), rn)
    }
  }
  return out
}

interface SheetParsed {
  meta: SheetMeta
  xml: string
  columns: ExpenseColumn[]
  rowOf: Map<string, number>
}

async function loadExpenseFile(file: string): Promise<{
  zip: JSZip
  sheets: SheetParsed[]
  supplierMap: Map<string, ExpenseColumn & { path: string }>
  duplicates: string[]
}> {
  const buf = await fs.readFile(file)
  const zip = await JSZip.loadAsync(buf)

  const sharedFile = zip.file('xl/sharedStrings.xml')
  const shared = sharedFile
    ? parseSharedStrings(await sharedFile.async('string'))
    : { list: [] as string[] }

  const metas = await listSheets(zip)
  const sheets: SheetParsed[] = []
  for (const meta of metas) {
    const f = zip.file(meta.path)
    if (!f) continue
    const xml = await f.async('string')
    const columns = readColumns(meta.name, xml, shared)
    if (columns.length === 0) continue
    sheets.push({ meta, xml, columns, rowOf: readDateRows(xml, shared) })
  }

  const supplierMap = new Map<string, ExpenseColumn & { path: string }>()
  const duplicates: string[] = []
  for (const s of sheets) {
    for (const c of s.columns) {
      if (supplierMap.has(c.supplier)) duplicates.push(c.supplier)
      else supplierMap.set(c.supplier, { ...c, path: s.meta.path })
    }
  }
  return { zip, sheets, supplierMap, duplicates }
}

/* ---------- 预览 ---------- */

export async function previewExpense(month: string): Promise<ExpensePreview> {
  const cfg = await readWritebackConfig()
  if (!cfg.enabled) return { ok: false, error: '写回开关是关的' }
  if (!cfg.expenseFile) return { ok: false, error: '还没指定支出表' }
  if (!existsSync(cfg.expenseFile)) {
    return { ok: false, error: `找不到支出表：${cfg.expenseFile}` }
  }

  try {
    const { sheets, supplierMap, duplicates } = await loadExpenseFile(cfg.expenseFile)
    if (sheets.length === 0) {
      return { ok: false, error: '这张表里没读到任何「供货商 + 结算」列，可能不是支出表模板' }
    }
    if (duplicates.length > 0) {
      return {
        ok: false,
        error: `这些供货商在多个 sheet 里重名，程序不敢乱写：${duplicates.slice(0, 6).join('、')}`
      }
    }

    const data = await readLedger()
    const monthBuys = data.purchases.filter((p) => p.date.startsWith(month) && p.amount !== 0)

    const cells: ExpenseCell[] = []
    const unknown = new Set<string>()

    for (const p of monthBuys) {
      const col = supplierMap.get(p.supplier)
      if (!col) {
        unknown.add(p.supplier)
        continue
      }
      const sheetParsed = sheets.find((s) => s.meta.name === col.sheet)
      if (!sheetParsed) {
        unknown.add(p.supplier)
        continue
      }
      const row = sheetParsed.rowOf.get(p.date)
      if (!row) {
        unknown.add(`${p.supplier}（表里没有 ${p.date} 这一行）`)
        continue
      }

      const ref = `${colToLetter(col.amountCol)}${row}`
      const rawCell = cellsOfRow(sheetParsed.xml, row, { list: [] }).get(col.amountCol)
      const oldText = rawCell?.text ?? ''
      const oldNum = num(oldText)
      const conflict = oldText.trim() !== '' && (oldNum === null || Math.abs(oldNum - p.amount) > 0.005)

      cells.push({
        ref,
        sheet: col.sheet,
        supplier: p.supplier,
        date: p.date,
        old: oldText,
        ...(rawCell?.formula ? { formula: rawCell.formula } : {}),
        next: p.amount,
        conflict
      })
    }

    // 同一天同一供货商多笔，先合并，避免后一笔覆盖前一笔
    const merged = new Map<string, ExpenseCell>()
    for (const c of cells) {
      const key = `${c.sheet}|${c.ref}`
      const cur = merged.get(key)
      if (cur) cur.next = Math.round((cur.next + c.next) * 100) / 100
      else merged.set(key, { ...c })
    }
    const finalCells = Array.from(merged.values()).sort(
      (a, b) => a.date.localeCompare(b.date) || a.sheet.localeCompare(b.sheet) || a.ref.localeCompare(b.ref)
    )

    return {
      ok: true,
      file: cfg.expenseFile,
      rows: monthBuys.length,
      cells: finalCells,
      conflictCount: finalCells.filter((c) => c.conflict).length,
      unknown: Array.from(unknown)
    }
  } catch (err) {
    void reportError('expense-preview', err)
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/* ---------- 写入 ---------- */

/** 只改一格：保留 s（样式）属性，删掉 t（共享字符串）属性 */
function setCellNumber(xml: string, ref: string, value: number): string {
  const m = /^([A-Z]+)(\d+)$/.exec(ref)
  if (!m) return xml
  const col = letterToCol(m[1])
  const rowNum = m[2]

  const rowRe = new RegExp(`(<row r="${rowNum}"[^>]*?)(\\/>|>([\\s\\S]*?)<\\/row>)`)
  const rm = rowRe.exec(xml)
  if (!rm) return xml

  const rowHead = rm[1]
  const selfClose = rm[2] === '/>'
  if (selfClose) {
    return (
      xml.slice(0, rm.index) +
      `${rowHead}><c r="${ref}"><v>${value}</v></c></row>` +
      xml.slice(rm.index + rm[0].length)
    )
  }

  const inner = rm[3]
  const cellRe = new RegExp(`<c r="${ref}"([^>]*?)(\\/>|>([\\s\\S]*?)<\\/c>)`)
  const cm = cellRe.exec(inner)

  let nextInner: string
  if (cm) {
    const attrs = (cm[1] ?? '').replace(/\st="[^"]*"/, '')
    const cellXml = `<c r="${ref}"${attrs}><v>${value}</v></c>`
    nextInner = inner.slice(0, cm.index) + cellXml + inner.slice(cm.index + cm[0].length)
  } else {
    // 格子里还没有这一格：按列序插进去，别插到行尾打乱顺序
    const cellXml = `<c r="${ref}"><v>${value}</v></c>`
    const re = /<c r="([A-Z]+)\d+"/g
    let inserted = false
    let mm: RegExpExecArray | null
    let insertAt = inner.length
    while ((mm = re.exec(inner))) {
      if (letterToCol(mm[1]) > col) {
        insertAt = mm.index
        inserted = true
        break
      }
    }
    nextInner = inner.slice(0, insertAt) + cellXml + inner.slice(insertAt)
    if (!inserted) nextInner = inner + cellXml
  }

  const newRow = `${rowHead}>${nextInner}</row>`
  return xml.slice(0, rm.index) + newRow + xml.slice(rm.index + rm[0].length)
}

export async function commitExpense(decisions: ExpenseDecision[]): Promise<ExpenseCommitResult> {
  const cfg = await readWritebackConfig()
  if (!cfg.expenseFile || !existsSync(cfg.expenseFile)) {
    return { ok: false, error: '找不到支出表' }
  }
  const todo = decisions.filter((d) => d.next !== null)
  if (todo.length === 0) return { ok: false, error: '没有要写的格子' }

  const file = cfg.expenseFile
  const dir = dirname(file)
  const bare = basename(file, '.xlsx')
  const backupDir = join(dir, '备份')

  try {
    // 1. 备份
    await fs.mkdir(backupDir, { recursive: true })
    const backup = join(backupDir, `${bare}-${stamp()}.xlsx`)
    await fs.copyFile(file, backup)

    // 2. 解包 → 只改目标格
    const buf = await fs.readFile(file)
    const zip = await JSZip.loadAsync(buf)
    const metas = await listSheets(zip)
    const pathOf = new Map(metas.map((m) => [m.name, m.path]))

    const bySheet = new Map<string, ExpenseDecision[]>()
    for (const d of todo) {
      const list = bySheet.get(d.sheet) ?? []
      list.push(d)
      bySheet.set(d.sheet, list)
    }

    let written = 0
    for (const [sheetName, list] of bySheet) {
      const path = pathOf.get(sheetName)
      const entry = path ? zip.file(path) : null
      if (!path || !entry) continue
      let xml = await entry.async('string')
      const before = xml
      for (const d of list) {
        xml = setCellNumber(xml, d.ref, d.next as number)
        written++
      }
      if (xml !== before) zip.file(path, xml)
    }

    // 3. 打开时强制重算，别让公式缓存值骗人
    const wbFile = zip.file('xl/workbook.xml')
    if (wbFile) {
      let wb = await wbFile.async('string')
      if (/<calcPr\b/.test(wb)) {
        if (/fullCalcOnLoad="(0|false)"/.test(wb)) {
          wb = wb.replace(/fullCalcOnLoad="(0|false)"/, 'fullCalcOnLoad="1"')
        } else if (!/fullCalcOnLoad=/.test(wb)) {
          wb = wb.replace(/<calcPr\b([^>]*?)\/>/, '<calcPr$1 fullCalcOnLoad="1"/>')
        }
      } else {
        wb = wb.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>')
      }
      zip.file('xl/workbook.xml', wb)
    }

    const out = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    })

    const tmp = join(dir, `.${bare}.tmp-${Date.now()}.xlsx`)
    await fs.writeFile(tmp, out)
    await fs.rename(tmp, file)

    const kept = decisions.filter((d) => d.next === null).length
    void logInfo(
      'expense',
      `writeback ${basename(file)} written=${written} kept=${kept} backup=${basename(backup)}`
    )
    return { ok: true, file, backup, written, kept }
  } catch (err) {
    void reportError('expense-writeback', err)
    const msg = err instanceof Error ? err.message : String(err)
    const hint = /EBUSY|EPERM|EACCES/i.test(msg)
      ? '文件正被 WPS / Excel 打开，先关掉再写'
      : msg
    return { ok: false, error: hint }
  }
}

/* ---------- IPC ---------- */

export function registerExpenseWritebackIpc(): void {
  ipcMain.handle('expense:preview', (_e, month: string) => previewExpense(month))

  ipcMain.handle('expense:commit', (_e, decisions: ExpenseDecision[]) =>
    Array.isArray(decisions) ? commitExpense(decisions) : { ok: false, error: '参数不对' }
  )

  ipcMain.handle('expense:pick', async () => {
    const res = await dialog.showOpenDialog({
      title: '指定支出统计表',
      properties: ['openFile'],
      filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
    })
    if (res.canceled || res.filePaths.length === 0) return { canceled: true }
    await saveWritebackConfig({ expenseFile: res.filePaths[0] })
    return { file: res.filePaths[0] }
  })

  ipcMain.handle('expense:config', () => readWritebackConfig())
}