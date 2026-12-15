/**
 * 菜品成本计算（3.1-M8）
 *
 * 纯函数，不碰 electron，渲染进程可以直接 import。
 *
 * 口径按《亿嘉酒店菜单成本核算与调整建议》来的：
 * 每道菜成本 = 主料 + 辅料 + 调料 + 燃料
 *  - 主料：净料用量 × 报价表最近一次进价，唯一要精确算的部分
 *  - 辅料 / 调料 / 燃料：按品类粗算固定金额，单菜可手改
 *
 * 取价口径：同「品名 + 单位」优先取钉住那家的最近一次报价；
 * 没钉才在全部报价里挑最新的，同一天多家都报了取最低的。
 */

/** 菜品分类，顺序就是表格里的排序 */
export const DISH_CATEGORIES = ['凉菜', '特色菜', '素菜', '热菜', '汤羹', '主食', '甜品', '其它'] as const

export type DishCategory = (typeof DISH_CATEGORIES)[number]

export interface CategoryRule {
  category: string
  /** 目标毛利率，低于这个算超标 */
  targetRate: number
  /** 辅料默认金额 */
  aux: number
  /** 调料默认金额 */
  seasoning: number
  /** 燃料默认金额 */
  fuel: number
}

/** 各品类的目标毛利线和三项粗算默认值，来自那份核算表的「成本口径」页 */
export const CATEGORY_RULES: CategoryRule[] = [
  { category: '凉菜', targetRate: 0.7, aux: 0.6, seasoning: 1.8, fuel: 0.3 },
  { category: '特色菜', targetRate: 0.55, aux: 2.5, seasoning: 2.2, fuel: 1.5 },
  { category: '素菜', targetRate: 0.68, aux: 0.8, seasoning: 1.0, fuel: 0.8 },
  { category: '热菜', targetRate: 0.58, aux: 1.5, seasoning: 2.0, fuel: 1.2 },
  { category: '汤羹', targetRate: 0.6, aux: 1.0, seasoning: 1.2, fuel: 0.9 },
  { category: '主食', targetRate: 0.65, aux: 0.3, seasoning: 0.5, fuel: 0.5 },
  { category: '甜品', targetRate: 0.7, aux: 1.0, seasoning: 0.3, fuel: 1.5 },
  // 其它：目前装的是免费送的小料（洋葱、蒜泥、咸菜这类），没有售价，毛利算不出来，
  // 但料钱得记，不然送出去的东西不知道花多少
  { category: '其它', targetRate: 0.6, aux: 0.2, seasoning: 0.2, fuel: 0.1 }
]

/** 认不得的分类按热菜算，别让页面崩 */
export function ruleOf(category: string): CategoryRule {
  return CATEGORY_RULES.find((r) => r.category === category) ?? CATEGORY_RULES[3]
}

/** 报价表里算成本要用到的那几列，不依赖 quote.service，避免把 electron 拖进渲染进程 */
export interface QuoteLite {
  name: string
  unit: string
  supplier: string
  price: number
  date: string
}

export interface DishLineLike {
  product: string
  unit: string
  qty: number
}

export interface LineCost {
  product: string
  unit: string
  qty: number
  /** 报价表里查到的单价；查不到就是 null */
  unitPrice: number | null
  supplier: string
  date: string
  amount: number
  /** 报价表里没有这个品名+单位 */
  missing: boolean
}

export interface DishCost {
  lines: LineCost[]
  /** 主料小计 */
  materialCost: number
  auxCost: number
  seasoningCost: number
  fuelCost: number
  /** 四项之和 */
  cost: number
  /** 毛利 = 售价 - 成本 */
  gross: number
  /** 毛利率，0.55 表示 55% */
  grossRate: number
  /** 这个品类该有的毛利率 */
  targetRate: number
  /** 达标了没有 */
  ok: boolean
  /** 几样料没行情 */
  missingCount: number
}

export function priceKey(name: string, unit: string): string {
  return `${name}|${unit}`
}

/**
 * 报价表压成「品名|单位 → 该用的那条」，供所有菜共用。
 *
 * 取价顺序：
 *  1. 这个品项钉了供货商，就只在那家的报价里挑最新的（店里固定几家进货，这才是真实进价）
 *  2. 没钉、或者钉的那家一条报价都没有，退回全部报价里挑：日期最新，同一天取最低
 */
export function latestPriceMap(
  quotes: QuoteLite[],
  pinned?: Record<string, string>
): Map<string, QuoteLite> {
  const groups = new Map<string, QuoteLite[]>()
  for (const q of quotes) {
    if (!q || typeof q.name !== 'string' || !q.name) continue
    const key = priceKey(q.name, q.unit || '')
    const arr = groups.get(key)
    if (arr) arr.push(q)
    else groups.set(key, [q])
  }

  const map = new Map<string, QuoteLite>()
  for (const [key, list] of groups) {
    const want = pinned?.[key]
    const mine = want ? list.filter((q) => q.supplier === want) : []
    const pool = mine.length > 0 ? mine : list
    let best = pool[0]
    for (const q of pool) {
      if (q.date > best.date) best = q
      else if (q.date === best.date && q.price < best.price) best = q
    }
    map.set(key, best)
  }
  return map
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function num(n: unknown, fallback = 0): number {
  const v = Number(n)
  return Number.isFinite(v) ? v : fallback
}

export interface DishCalcInput {
  price: number
  category: string
  auxCost: number
  seasoningCost: number
  fuelCost: number
  lines: DishLineLike[]
}

export function calcDish(dish: DishCalcInput, priceMap: Map<string, QuoteLite>): DishCost {
  const lines: LineCost[] = (dish.lines || []).map((l) => {
    const hit = priceMap.get(priceKey(l.product || '', l.unit || ''))
    const qty = num(l.qty)
    return {
      product: l.product || '',
      unit: l.unit || '',
      qty,
      unitPrice: hit ? hit.price : null,
      supplier: hit ? hit.supplier : '',
      date: hit ? hit.date : '',
      amount: hit ? round2(hit.price * qty) : 0,
      missing: !hit
    }
  })

  const materialCost = round2(lines.reduce((s, l) => s + l.amount, 0))
  const auxCost = round2(num(dish.auxCost))
  const seasoningCost = round2(num(dish.seasoningCost))
  const fuelCost = round2(num(dish.fuelCost))
  const cost = round2(materialCost + auxCost + seasoningCost + fuelCost)

  const price = num(dish.price)
  const gross = round2(price - cost)
  const grossRate = price > 0 ? gross / price : 0
  const rule = ruleOf(dish.category)

  return {
    lines,
    materialCost,
    auxCost,
    seasoningCost,
    fuelCost,
    cost,
    gross,
    grossRate,
    targetRate: rule.targetRate,
    ok: grossRate >= rule.targetRate,
    missingCount: lines.filter((l) => l.missing).length
  }
}

/** 毛利率分档：达到目标算好，差 8 个点以内算薄，再低就是有问题 */
export type MarginLevel = 'ok' | 'thin' | 'bad'

export function marginLevel(rate: number, target: number): MarginLevel {
  if (rate >= target) return 'ok'
  if (rate >= target - 0.08) return 'thin'
  return 'bad'
}