import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDbDir } from './paths'
import { writeJsonAtomic } from './fs-safe'
import { guessQuoteCategory, normalizeQuoteCategory } from './quote.category'

/**
 * 食材报价台账（3.1-M7）
 *
 * 一件事：记住「谁家、哪天、什么价」。
 * 同品名同规格每次报价都留一条，不覆盖，这样才比得出涨跌。
 * 文件：<db>/quote.json，跟 salary.json 一个目录。
 * 第一次读不到就落一份示例，之后以文件为准。
 * 每次写之前把旧文件复制成 quote.json.bak。
 */

export interface QuoteRecord {
  id: string
  /** 品名，比价按「品名 + 单位 + 规格」成组 */
  name: string
  /** 食材品类，见 quote.category.ts 的 QUOTE_CATEGORIES。空串＝还没归类 */
  category: string
  /** 计价单位：斤 / 公斤 / 件 / 袋 / 箱。单价是「元/这个单位」 */
  unit: string
  /** 包装或品质说明，比如 20L / 25kg / 土猪。可以空着 */
  spec: string
  supplier: string
  price: number
  /** 报价日 YYYY-MM-DD */
  date: string
  /** 这个价含不含运费。默认不含，勾了才当含运费 */
  freight: boolean
  note: string
  updatedAt: number
}

export interface QuoteData {
  items: QuoteRecord[]
  /**
   * 每个「品名|单位」固定从哪家进货。
   * 嘴哥店里是固定几家供货，不是谁便宜买谁——所以取价先认这个，没钉才退回比价取最低。
   */
  pinned: Record<string, string>
  updatedAt: number
}

export interface QuoteInput {
  id?: string
  name: string
  category?: string
  unit?: string
  spec?: string
  supplier: string
  price: number
  date?: string
  freight?: boolean
  note?: string
}

function today(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 示例数据：镇上一家中餐馆常见的那几样，含两家比价和一次涨价 */
function seedData(): QuoteData {
  // 品名, 单位, 规格, 供货商, 单价, 报价日, 含运费
  const rows: Array<[string, string, string, string, number, string, boolean]> = [
    ['五花肉', '斤', '', '李强', 13.5, '2026-12-14', false],
    ['五花肉', '斤', '', '李强', 13.0, '2026-12-10', false],
    ['五花肉', '斤', '', '王二麻子', 12.8, '2026-12-14', false],
    ['前腿肉', '斤', '', '李强', 12.0, '2026-12-14', false],
    ['土豆', '斤', '', '张老三', 1.8, '2026-12-13', false],
    ['土豆', '斤', '', '李强', 2.0, '2026-12-13', false],
    ['大白菜', '斤', '', '张老三', 0.9, '2026-12-12', false],
    ['鲤鱼', '斤', '', '王二麻子', 6.5, '2026-12-13', false],
    ['草鱼', '斤', '', '王二麻子', 7.2, '2026-12-14', false],
    ['鸡蛋', '斤', '', '李强', 4.6, '2026-12-11', false],
    ['大豆油', '件', '20L', '张老三', 168, '2026-12-09', true],
    ['面粉', '袋', '25kg', '李强', 92, '2026-12-08', true],
    ['冻带鱼', '件', '10斤', '王二麻子', 380, '2026-12-07', false]
  ]
  const items: QuoteRecord[] = rows.map((r, i) => ({
    id: `quo-seed-${String(i + 1).padStart(2, '0')}`,
    name: r[0],
    category: guessQuoteCategory(r[0]),
    unit: r[1],
    spec: r[2],
    supplier: r[3],
    price: r[4],
    date: r[5],
    freight: r[6],
    note: '',
    updatedAt: 0
  }))
  return { items, pinned: {}, updatedAt: 0 }
}

async function dataPath(): Promise<string> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  return join(dir, 'quote.json')
}

/** 字段兜底，手改坏了也不至于把页面拖崩 */
function normalize(d: Partial<QuoteData> | null | undefined): QuoteData {
  const items: QuoteRecord[] = []
  for (const raw of Array.isArray(d?.items) ? d.items : []) {
    if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) continue
    if (typeof raw.supplier !== 'string' || !raw.supplier.trim()) continue
    const price = Number(raw.price)
    if (!Number.isFinite(price)) continue
    items.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : `quo-${items.length + 1}`,
      name: raw.name.trim(),
      // 老数据没有品类，读的时候按品名补一次，不写回文件，等下次编辑才落盘
      category: normalizeQuoteCategory(raw.category) || guessQuoteCategory(raw.name),
      unit: typeof raw.unit === 'string' ? raw.unit.trim() : '',
      spec: typeof raw.spec === 'string' ? raw.spec.trim() : '',
      supplier: raw.supplier.trim(),
      price,
      date: typeof raw.date === 'string' && raw.date ? raw.date : today(),
      freight: raw.freight === true,
      note: typeof raw.note === 'string' ? raw.note : '',
      updatedAt: Number(raw.updatedAt) || 0
    })
  }
  return { items, pinned: normalizePinned(d?.pinned), updatedAt: Number(d?.updatedAt) || 0 }
}

/** 钉住的供货商：只留非空的键值对，手改坏了不至于把取价拖崩 */
function normalizePinned(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof k === 'string' && k.includes('|') && typeof v === 'string' && v.trim()) {
      out[k] = v.trim()
    }
  }
  return out
}

export async function readQuote(): Promise<QuoteData> {
  const file = await dataPath()
  if (!existsSync(file)) {
    const fresh = seedData()
    await writeJsonAtomic(file, fresh)
    return fresh
  }
  try {
    const raw = await fs.readFile(file, 'utf-8')
    // 文件在但 items 是空数组＝用户自己清过，别再拿示例数据糊上去
    return normalize(JSON.parse(raw) as Partial<QuoteData>)
  } catch {
    return seedData()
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

async function writeQuote(data: QuoteData): Promise<QuoteData> {
  const file = await dataPath()
  const next: QuoteData = { ...data, updatedAt: Date.now() }
  await backup(file)
  await writeJsonAtomic(file, next)
  return next
}

/** 写串行，避免两笔连着记时后一次抹掉前一次 */
let writeChain: Promise<unknown> = Promise.resolve()

function queued<T>(task: () => Promise<T>): Promise<T> {
  const run = writeChain.then(task, task)
  writeChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

export function saveQuote(input: QuoteInput): Promise<QuoteData> {
  return queued(async () => {
    const data = await readQuote()
    const name = (input.name || '').trim()
    const supplier = (input.supplier || '').trim()
    const price = Number(input.price)
    if (!name) throw new Error('品名不能为空')
    if (!supplier) throw new Error('供货商不能为空')
    if (!Number.isFinite(price) || price <= 0) throw new Error('单价要大于 0')

    const spec = (input.spec || '').trim()
    const unit = (input.unit || '').trim()
    const date = input.date && /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? input.date : today()
    const category = normalizeQuoteCategory(input.category) || guessQuoteCategory(name)

    const list = data.items.slice()
    const idx = input.id ? list.findIndex((q) => q.id === input.id) : -1

    if (idx >= 0) {
      list[idx] = {
        ...list[idx],
        name,
        category,
        unit,
        spec,
        supplier,
        price,
        date,
        freight: input.freight === true,
        note: input.note ?? list[idx].note,
        updatedAt: Date.now()
      }
    } else {
      list.push({
        id: `quo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        category,
        unit,
        spec,
        supplier,
        price,
        date,
        freight: input.freight === true,
        note: input.note ?? '',
        updatedAt: Date.now()
      })
    }
    return writeQuote({ ...data, items: list })
  })
}

export function deleteQuote(id: string): Promise<QuoteData> {
  return queued(async () => {
    const data = await readQuote()
    return writeQuote({ ...data, items: data.items.filter((q) => q.id !== id) })
  })
}

/**
 * 钉住某样货固定从哪家进。传空字符串就是取消钉，退回比价取最低。
 * 每月换供货商就再钉一次，不用改历史报价。
 */
export function pinSupplier(name: string, unit: string, supplier: string): Promise<QuoteData> {
  return queued(async () => {
    const data = await readQuote()
    const n = (name || '').trim()
    if (!n) throw new Error('品名不能为空')
    const key = `${n}|${(unit || '').trim()}`
    const pinned = { ...data.pinned }
    const s = (supplier || '').trim()
    if (s) pinned[key] = s
    else delete pinned[key]
    return writeQuote({ ...data, pinned })
  })
}

export function resetQuote(): Promise<QuoteData> {
  return queued(async () => writeQuote(seedData()))
}

/**
 * 报价弹窗草稿（3.1-M19 补）
 *
 * 填到一半关窗、切页面、断电，敲进去的东西还在。
 * 存 db/quote-draft.json，跟报价台账完全分开——草稿永远不参与比价，也不进成本。
 */
export interface QuoteDraftState {
  savedAt: string
  name: string
  category: string
  unit: string
  spec: string
  supplier: string
  price: string
  date: string
  freight: boolean
  note: string
}

async function quoteDraftPath(): Promise<string> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  return join(dir, 'quote-draft.json')
}

export async function saveQuoteDraft(d: QuoteDraftState): Promise<void> {
  await writeJsonAtomic(await quoteDraftPath(), d)
}

export async function loadQuoteDraft(): Promise<QuoteDraftState | null> {
  const file = await quoteDraftPath()
  if (!existsSync(file)) return null
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8')) as QuoteDraftState
  } catch {
    return null
  }
}

export async function clearQuoteDraft(): Promise<void> {
  const file = await quoteDraftPath()
  if (existsSync(file)) await fs.unlink(file)
}

export function registerQuoteIpc(): void {
  ipcMain.handle('quote:get', async () => readQuote())
  ipcMain.handle('quote:save', async (_e, input: QuoteInput) => saveQuote(input))
  ipcMain.handle('quote:delete', async (_e, id: string) => deleteQuote(id))
  ipcMain.handle('quote:reset', async () => resetQuote())
  ipcMain.handle('quote:pin', async (_e, name: string, unit: string, supplier: string) =>
    pinSupplier(name, unit, supplier)
  )
  ipcMain.handle('quote:draft:save', async (_e, d: QuoteDraftState) => saveQuoteDraft(d))
  ipcMain.handle('quote:draft:load', async () => loadQuoteDraft())
  ipcMain.handle('quote:draft:clear', async () => clearQuoteDraft())
}