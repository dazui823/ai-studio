import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDbDir } from './paths'
import { ruleOf } from './dish.calc'

/**
 * 菜单 / 菜品库（3.1-M8）
 *
 * 每道菜的成本 = 主料 + 辅料 + 调料 + 燃料。
 * 主料去 quote.json 里按「品名 + 单位」取最近一次报价算；
 * 辅料/调料/燃料按品类给默认金额（见 dish.calc 的 CATEGORY_RULES），单菜可以手改。
 * 文件：<db>/dish.json，第一次读不到就落一份示例，之后以文件为准。
 * 每次写之前把旧文件复制成 dish.json.bak。
 */

export interface DishLine {
  /** 主料品名，必须和报价表里的品名一字不差 */
  product: string
  /** 计价单位，跟着报价表走：斤 / 袋 / 件 */
  unit: string
  /** 用量，按 unit 计。0.8 就是八两，0.008 袋就是 4 两米 */
  qty: number
}

export interface DishItem {
  id: string
  name: string
  /** 凉菜 / 特色菜 / 素菜 / 热菜 / 汤羹 / 主食 */
  category: string
  /** 售价 */
  price: number
  /** 辅料成本（粗算） */
  auxCost: number
  /** 调料成本（粗算） */
  seasoningCost: number
  /** 燃料成本（粗算） */
  fuelCost: number
  /** 只放主料，辅料调料燃料走金额 */
  lines: DishLine[]
  note: string
  updatedAt: number
}

export interface DishData {
  items: DishItem[]
  updatedAt: number
}

export interface DishInput {
  id?: string
  name: string
  category?: string
  price: number
  auxCost?: number
  seasoningCost?: number
  fuelCost?: number
  lines: DishLine[]
  note?: string
}

function seedData(): DishData {
  // 菜名, 分类, 售价, 辅料, 调料, 燃料, 主料[品名, 单位, 用量]
  // 数值对齐《菜单成本核算总表》里同款菜的口径，主料价走报价表
  const rows: Array<
    [string, string, number, number, number, number, Array<[string, string, number]>]
  > = [
    ['拍黄瓜', '凉菜', 16, 0.6, 1.8, 0.3, [['黄瓜', '斤', 0.8]]],
    ['乾隆白菜', '凉菜', 20, 0.6, 1.8, 0.3, [['大白菜', '斤', 0.6]]],
    ['红烧排骨', '特色菜', 68, 2.5, 2.2, 1.5, [['排骨', '斤', 1.2]]],
    ['清蒸鲈鱼', '特色菜', 68, 2.5, 2.2, 1.5, [['鲈鱼', '斤', 1.2]]],
    ['酸辣土豆丝', '素菜', 18, 0.8, 1.0, 0.8, [['土豆', '斤', 0.7]]],
    ['鱼香茄子', '素菜', 28, 0.8, 1.0, 0.8, [['茄子', '斤', 0.8]]],
    ['回锅肉', '热菜', 42, 1.5, 2.0, 1.2, [['五花肉', '斤', 0.5]]],
    [
      '西红柿炒蛋',
      '热菜',
      22,
      1.5,
      2.0,
      1.2,
      [
        ['鸡蛋', '斤', 0.4],
        ['西红柿', '斤', 0.5]
      ]
    ],
    ['京酱肉丝', '热菜', 35, 1.5, 2.0, 1.2, [['前腿肉', '斤', 0.5]]],
    ['酸辣豆腐汤', '汤羹', 18, 1.0, 1.2, 0.9, [['豆腐', '斤', 0.4]]],
    ['米饭', '主食', 3, 0.3, 0.5, 0.5, [['大米', '袋', 0.004]]],
    [
      '酱肉包',
      '主食',
      15,
      0.3,
      0.5,
      0.5,
      [
        ['面粉', '袋', 0.006],
        ['前腿肉', '斤', 0.3]
      ]
    ]
  ]

  const items: DishItem[] = rows.map((r, i) => ({
    id: `dish-seed-${String(i + 1).padStart(2, '0')}`,
    name: r[0],
    category: r[1],
    price: r[2],
    auxCost: r[3],
    seasoningCost: r[4],
    fuelCost: r[5],
    lines: r[6].map((l) => ({ product: l[0], unit: l[1], qty: l[2] })),
    note: '',
    updatedAt: 0
  }))
  return { items, updatedAt: 0 }
}

async function dataPath(): Promise<string> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  return join(dir, 'dish.json')
}

function money(n: unknown, fallback: number): number {
  const v = Number(n)
  return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : fallback
}

function normalize(d: Partial<DishData> | null | undefined): DishData {
  const items: DishItem[] = []
  for (const raw of Array.isArray(d?.items) ? d.items : []) {
    if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) continue
    const price = Number(raw.price)
    if (!Number.isFinite(price)) continue

    const lines: DishLine[] = []
    for (const l of Array.isArray(raw.lines) ? raw.lines : []) {
      if (!l || typeof l.product !== 'string' || !l.product.trim()) continue
      const qty = Number(l.qty)
      if (!Number.isFinite(qty)) continue
      lines.push({
        product: l.product.trim(),
        unit: typeof l.unit === 'string' ? l.unit.trim() : '',
        qty
      })
    }

    const category = typeof raw.category === 'string' && raw.category ? raw.category : '热菜'
    const rule = ruleOf(category)
    items.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : `dish-${items.length + 1}`,
      name: raw.name.trim(),
      category,
      price,
      // 老数据没有这三项，按品类默认值补上，不至于算出个残缺成本
      auxCost: money(raw.auxCost, rule.aux),
      seasoningCost: money(raw.seasoningCost, rule.seasoning),
      fuelCost: money(raw.fuelCost, rule.fuel),
      lines,
      note: typeof raw.note === 'string' ? raw.note : '',
      updatedAt: Number(raw.updatedAt) || 0
    })
  }
  return { items, updatedAt: Number(d?.updatedAt) || 0 }
}

export async function readDish(): Promise<DishData> {
  const file = await dataPath()
  if (!existsSync(file)) {
    const fresh = seedData()
    await fs.writeFile(file, JSON.stringify(fresh, null, 2), 'utf-8')
    return fresh
  }
  try {
    const raw = await fs.readFile(file, 'utf-8')
    const data = normalize(JSON.parse(raw) as Partial<DishData>)
    if (data.items.length === 0) {
      const fresh = seedData()
      await fs.writeFile(file, JSON.stringify(fresh, null, 2), 'utf-8')
      return fresh
    }
    return data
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

async function writeDish(data: DishData): Promise<DishData> {
  const file = await dataPath()
  const next: DishData = { ...data, updatedAt: Date.now() }
  await backup(file)
  await fs.writeFile(file, JSON.stringify(next, null, 2), 'utf-8')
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

export function saveDish(input: DishInput): Promise<DishData> {
  return queued(async () => {
    const data = await readDish()
    const name = (input.name || '').trim()
    const price = Number(input.price)
    if (!name) throw new Error('菜名不能为空')
    if (!Number.isFinite(price) || price < 0) throw new Error('售价不能是负数')

    const lines: DishLine[] = []
    for (const l of Array.isArray(input.lines) ? input.lines : []) {
      const product = (l.product || '').trim()
      const qty = Number(l.qty)
      if (!product) continue
      if (!Number.isFinite(qty) || qty <= 0) continue
      lines.push({ product, unit: (l.unit || '').trim(), qty })
    }
    if (lines.length === 0) throw new Error('至少得有个主料，不然算不出成本')

    const category = (input.category || '').trim() || '热菜'
    const rule = ruleOf(category)

    const list = data.items.slice()
    const idx = input.id ? list.findIndex((d) => d.id === input.id) : -1

    if (idx >= 0) {
      list[idx] = {
        ...list[idx],
        name,
        category,
        price,
        auxCost: money(input.auxCost, rule.aux),
        seasoningCost: money(input.seasoningCost, rule.seasoning),
        fuelCost: money(input.fuelCost, rule.fuel),
        lines,
        note: input.note ?? list[idx].note,
        updatedAt: Date.now()
      }
    } else {
      list.push({
        id: `dish-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name,
        category,
        price,
        auxCost: money(input.auxCost, rule.aux),
        seasoningCost: money(input.seasoningCost, rule.seasoning),
        fuelCost: money(input.fuelCost, rule.fuel),
        lines,
        note: input.note ?? '',
        updatedAt: Date.now()
      })
    }
    return writeDish({ ...data, items: list })
  })
}

export function deleteDish(id: string): Promise<DishData> {
  return queued(async () => {
    const data = await readDish()
    return writeDish({ ...data, items: data.items.filter((d) => d.id !== id) })
  })
}

export function resetDish(): Promise<DishData> {
  return queued(async () => writeDish(seedData()))
}

export function registerDishIpc(): void {
  ipcMain.handle('dish:get', async () => readDish())
  ipcMain.handle('dish:save', async (_e, input: DishInput) => saveDish(input))
  ipcMain.handle('dish:delete', async (_e, id: string) => deleteDish(id))
  ipcMain.handle('dish:reset', async () => resetDish())
}