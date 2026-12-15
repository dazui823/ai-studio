import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDbDir } from './paths'
import { COMBO_KINDS, COMBO_GROUPS } from './combo.const'

export { COMBO_KINDS, COMBO_GROUPS }

/**
 * 套餐台账（3.1-M17）
 *
 * 一件事：记住「这个价卖这些菜」。
 * 套餐里只存菜品的 id 和名字快照，价格永远回到菜品库现取——
 * 菜品改价了，套餐的单点合计立刻跟着变，不用回来重算。
 * 文件：<db>/combo.json，跟 dish.json 一个目录。
 * 每次写之前把旧文件复制成 combo.json.bak。
 */

export interface ComboItem {
  /** 菜品库里的记录 id。库里删了这道菜，这里会亮红 */
  dishId: string
  /** 菜名快照，菜品库那条被删了也能看出原本是哪道 */
  name: string
  /** 套餐里的分组：凉菜 / 热菜 / 汤 / 主食 / 菜品 */
  group: string
}

export interface ComboRecord {
  id: string
  name: string
  /** 散客套餐 | 宴席 */
  kind: string
  /** 这套卖多少钱 */
  price: number
  items: ComboItem[]
  note: string
  updatedAt: number
}

export interface ComboData {
  items: ComboRecord[]
  updatedAt: number
}

export interface ComboInput {
  id?: string
  name: string
  kind?: string
  price: number
  items: ComboItem[]
  note?: string
}

/**
 * 七套套餐的初始数据。
 * 来源：老板电脑桌面三份 docx（酒店套餐 2026.11.24 A/B 版、婚宴套餐 2026.6.11 版）
 * ＋ 一张三档宴席对照图，2026-12-15 逐字核对过，菜品 id 全部对得上菜品库。
 */
function seedData(): ComboData {
  // 菜名 → [id, 规格分组]；id 取自 2026-12-15 的 dish.json
  const D: Record<string, [string, string]> = {
    老醋蛰头: ['dish-gcwmgb', '凉菜'],
    御品骏香肉: ['dish-180umg', '凉菜'],
    花生米藕片: ['dish-xhio70', '凉菜'],
    养生木耳: ['dish-nklq5i', '凉菜'],
    田园玉米排骨: ['dish-f0q5fs', '热菜'],
    农家炖鸡块: ['dish-a66at', '热菜'],
    清蒸鲈鱼: ['dish-j5f84a', '热菜'],
    盐水虾: ['dish-3rf0fb', '热菜'],
    烧有机菜花: ['dish-h0lews', '素菜'],
    清炒素什锦: ['dish-4345qa', '素菜'],
    蝴蝶馍扣肉: ['dish-6npqqg', '热菜'],
    松子玉米: ['dish-kc9c29', '素菜'],
    滑菇鸡蛋汤: ['dish-b63zkd', '汤'],
    馒头: ['dish-49w7f', '主食'],
    风味手掰肠: ['dish-1ey1nl', '凉菜'],
    五香油豆皮: ['dish-5jhi8x', '凉菜'],
    灰灰菜: ['dish-3qdo69', '凉菜'],
    亿嘉烧鸡: ['dish-o4oq23', '凉菜'],
    黄豆焖鲈鱼: ['dish-v46z93', '热菜'],
    腰果虾仁: ['dish-gc0n74', '热菜'],
    双耳西芹: ['dish-n5wjdw', '素菜'],
    关东小炒肉: ['dish-2owopu', '热菜'],
    脆皮芝麻羊肉酥: ['dish-nr2ueh', '热菜'],
    八宝饭: ['dish-3l4o1m', '主食'],
    大锅菜: ['dish-3mp5ql', '主食'],
    麻汁豆角: ['dish-burdqf', '凉菜'],
    家乡蒸菜: ['dish-m6ujww', '凉菜'],
    荷塘月色: ['dish-g3lifm', '素菜'],
    酱香肘子: ['dish-do37qh', '热菜'],
    清蒸深海鲽鱼: ['dish-krczr7', '热菜'],
    目鱼花炒虾仁: ['dish-e4pkvj', '热菜'],
    萝卜炖羊肉: ['dish-vjfmrd', '汤'],
    空心馍牛柳: ['dish-6tiyo3', '热菜'],
    红烧狮子头: ['dish-gh32gw', '热菜'],
    炸鲜奶: ['dish-3qn48f', '热菜'],
    蔬菜肉汤: ['dish-fmwe7a', '主食'],
    炝拌粉皮: ['dish-ix0gyj', '凉菜'],
    蒜爆鱼: ['dish-3tqmkj', '热菜'],
    鱼香肉丝: ['dish-bzlsdc', '热菜'],
    香炸小河虾: ['dish-9o4q52', '热菜'],
    青瓜杏仁汤: ['dish-1342qh', '汤'],
    乾隆白菜: ['dish-nvcl32', '凉菜'],
    老醋六样: ['dish-gd68az', '凉菜'],
    金玉良缘卷: ['dish-ssh0wz', '热菜'],
    尖椒焖豆皮: ['dish-g43iy1', '素菜'],
    醋溜木须: ['dish-dusbrl', '热菜'],
    黑椒牛仔粒: ['dish-yt3bk9', '热菜'],
    开胃酸辣汤: ['dish-29s8vb', '汤'],
    汆拌羊肉: ['dish-jkrmja', '热菜'],
    炸脆叶: ['dish-3qi3bt', '素菜'],
    蜜汁山药: ['dish-fgdt26', '热菜'],
    耗油烧茼蒿: ['dish-n5fbav', '素菜']
  }

  const build = (names: string[]): ComboItem[] =>
    names.map((n) => {
      const hit = D[n]
      return { dishId: hit ? hit[0] : '', name: n, group: hit ? hit[1] : '菜品' }
    })

  // 名字, 类型, 售价, 菜品
  const sets: Array<[string, string, number, string[]]> = [
    [
      '佳人天成宴',
      '宴席',
      480,
      [
        '老醋蛰头', '御品骏香肉', '花生米藕片', '养生木耳', '田园玉米排骨', '农家炖鸡块',
        '清蒸鲈鱼', '盐水虾', '烧有机菜花', '清炒素什锦', '蝴蝶馍扣肉', '松子玉米',
        '滑菇鸡蛋汤', '馒头'
      ]
    ],
    [
      '地久天长宴',
      '宴席',
      550,
      [
        '御品骏香肉', '风味手掰肠', '五香油豆皮', '灰灰菜', '田园玉米排骨', '亿嘉烧鸡',
        '黄豆焖鲈鱼', '腰果虾仁', '双耳西芹', '关东小炒肉', '脆皮芝麻羊肉酥', '八宝饭',
        '大锅菜', '馒头'
      ]
    ],
    [
      '家有喜事宴',
      '宴席',
      650,
      [
        '麻汁豆角', '家乡蒸菜', '御品骏香肉', '荷塘月色', '酱香肘子', '亿嘉烧鸡',
        '清蒸深海鲽鱼', '目鱼花炒虾仁', '萝卜炖羊肉', '空心馍牛柳', '红烧狮子头', '炸鲜奶',
        '蔬菜肉汤', '馒头'
      ]
    ],
    [
      '140元套餐 A款',
      '散客套餐',
      140,
      ['花生米藕片', '炝拌粉皮', '蒜爆鱼', '鱼香肉丝', '香炸小河虾', '青瓜杏仁汤']
    ],
    [
      '280元套餐 B款',
      '散客套餐',
      280,
      ['乾隆白菜', '老醋六样', '蒜爆鱼', '金玉良缘卷', '尖椒焖豆皮', '醋溜木须', '黑椒牛仔粒', '开胃酸辣汤']
    ],
    [
      '360元套餐 C款',
      '散客套餐',
      360,
      [
        '乾隆白菜', '老醋六样', '蒜爆鱼', '金玉良缘卷', '汆拌羊肉', '醋溜木须',
        '黑椒牛仔粒', '炸脆叶', '蜜汁山药', '开胃酸辣汤'
      ]
    ],
    [
      '420元套餐 D款',
      '散客套餐',
      420,
      [
        '乾隆白菜', '老醋六样', '蒜爆鱼', '金玉良缘卷', '汆拌羊肉', '尖椒焖豆皮',
        '醋溜木须', '黑椒牛仔粒', '炸脆叶', '耗油烧茼蒿', '蜜汁山药', '开胃酸辣汤'
      ]
    ]
  ]

  const items: ComboRecord[] = sets.map((s, i) => ({
    id: `combo-${String(i + 1).padStart(2, '0')}`,
    name: s[0],
    kind: s[1],
    price: s[2],
    items: build(s[3]),
    note: '',
    updatedAt: 0
  }))
  return { items, updatedAt: 0 }
}

async function dataPath(): Promise<string> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  return join(dir, 'combo.json')
}

/** 字段兜底，手改坏了也不至于把页面拖崩 */
function normalize(d: Partial<ComboData> | null | undefined): ComboData {
  const items: ComboRecord[] = []
  for (const raw of Array.isArray(d?.items) ? d.items : []) {
    if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) continue
    const price = Number(raw.price)
    if (!Number.isFinite(price)) continue
    const list: ComboItem[] = []
    for (const it of Array.isArray(raw.items) ? raw.items : []) {
      if (!it || typeof it.name !== 'string' || !it.name.trim()) continue
      list.push({
        dishId: typeof it.dishId === 'string' ? it.dishId : '',
        name: it.name.trim(),
        group: typeof it.group === 'string' && it.group ? it.group : '菜品'
      })
    }
    items.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : `combo-${items.length + 1}`,
      name: raw.name.trim(),
      kind: COMBO_KINDS.includes(raw.kind as never) ? raw.kind : '散客套餐',
      price,
      items: list,
      note: typeof raw.note === 'string' ? raw.note : '',
      updatedAt: Number(raw.updatedAt) || 0
    })
  }
  return { items, updatedAt: Number(d?.updatedAt) || 0 }
}

export async function readCombo(): Promise<ComboData> {
  const file = await dataPath()
  if (!existsSync(file)) {
    const fresh = seedData()
    await fs.writeFile(file, JSON.stringify(fresh, null, 2), 'utf-8')
    return fresh
  }
  try {
    const raw = await fs.readFile(file, 'utf-8')
    // 文件在但 items 是空数组＝用户自己删干净了，别再拿示例数据糊上去
    return normalize(JSON.parse(raw) as Partial<ComboData>)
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

async function writeCombo(data: ComboData): Promise<ComboData> {
  const file = await dataPath()
  const next: ComboData = { ...data, updatedAt: Date.now() }
  await backup(file)
  await fs.writeFile(file, JSON.stringify(next, null, 2), 'utf-8')
  return next
}

/** 写串行，避免两笔连着存时后一次抹掉前一次 */
let writeChain: Promise<unknown> = Promise.resolve()

function queued<T>(task: () => Promise<T>): Promise<T> {
  const run = writeChain.then(task, task)
  writeChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

export function saveCombo(input: ComboInput): Promise<ComboData> {
  return queued(async () => {
    const data = await readCombo()
    const name = (input.name || '').trim()
    const price = Number(input.price)
    if (!name) throw new Error('套餐名不能为空')
    if (!Number.isFinite(price) || price <= 0) throw new Error('售价要大于 0')
    const list = Array.isArray(input.items) ? input.items : []
    if (list.length === 0) throw new Error('套餐里至少得有一道菜')

    const items = data.items.slice()
    const idx = input.id ? items.findIndex((c) => c.id === input.id) : -1
    const rec: ComboRecord = {
      id: idx >= 0 ? items[idx].id : `combo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      kind: COMBO_KINDS.includes((input.kind || '') as never) ? (input.kind as string) : '散客套餐',
      price,
      items: list.map((it) => ({
        dishId: typeof it.dishId === 'string' ? it.dishId : '',
        name: (it.name || '').trim(),
        group: it.group || '菜品'
      })),
      note: input.note ?? '',
      updatedAt: Date.now()
    }
    if (idx >= 0) items[idx] = rec
    else items.push(rec)
    return writeCombo({ ...data, items })
  })
}

export function deleteCombo(id: string): Promise<ComboData> {
  return queued(async () => {
    const data = await readCombo()
    return writeCombo({ ...data, items: data.items.filter((c) => c.id !== id) })
  })
}

export function resetCombo(): Promise<ComboData> {
  return queued(async () => writeCombo(seedData()))
}

export function registerComboIpc(): void {
  ipcMain.handle('combo:get', async () => readCombo())
  ipcMain.handle('combo:save', async (_e, input: ComboInput) => saveCombo(input))
  ipcMain.handle('combo:delete', async (_e, id: string) => deleteCombo(id))
  ipcMain.handle('combo:reset', async () => resetCombo())
}