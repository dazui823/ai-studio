/**
 * 库存计算（3.1-M9）
 *
 * 纯函数，不碰 electron 也不碰 fs，渲染进程可以直接 import。
 *
 * 口径：倒挤法
 *   期初存量 + 本期进货 − 期末盘点 = 本期实际消耗
 * 进货现在只记了钱，所以先按「金额」倒挤；数量口径等采购页加数量栏再开。
 *
 * 单价一律取报价表最近一次进价（复用 dish.calc 的 latestPriceMap）。
 * 已知偏差：期初和期末都用同一个当前价折算，进价涨跌不会体现在消耗里。
 */

import { priceKey, type QuoteLite } from './dish.calc'

export interface StockItemLike {
  product: string
  unit: string
  /** 安全线，低于这个数量就提示补货。0 表示不管 */
  safetyQty: number
}

export interface StockLineLike {
  product: string
  unit: string
  qty: number
}

/** 一张盘点单只要日期和明细，别的字段不关心 */
export interface CountLike {
  date: string
  lines: StockLineLike[]
}

export interface StockRow {
  product: string
  unit: string
  safetyQty: number
  /** 该品名最近一次盘点的数量，没盘过就是 0 */
  qty: number
  unitPrice: number | null
  amount: number
  /** 最近一次盘点日期，没盘过是空串 */
  lastDate: string
  /** 距今天数，没盘过给 -1 */
  daysSince: number
  /** 低于安全线 */
  low: boolean
  /** 报价表里没有这个品名+单位，金额算不准 */
  missing: boolean
}

export interface StockView {
  rows: StockRow[]
  /** 库存总金额 */
  totalAmount: number
  /** 低于安全线的品项数 */
  lowCount: number
  /** 超过 30 天没盘的品项数 */
  staleCount: number
  /** 缺行情的品项数 */
  missingCount: number
  /** 最近一次盘点日期，没盘过是空串 */
  lastCountDate: string
}

export interface UsageView {
  fromDate: string
  toDate: string
  openingAmount: number
  /** 期间进货金额（食材 + 酒水） */
  purchaseAmount: number
  closingAmount: number
  /** 倒挤出来的消耗 = 期初 + 进货 − 期末 */
  usage: number
  /** 期初或期末有品项没行情，数字不准 */
  missingCount: number
  /** 期间几天 */
  days: number
  /** 两张盘点单都盘到的品项数——只有这些是真倒挤 */
  bothCount: number
  /** 品档总数，用来算覆盖率 */
  itemTotal: number
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

/** 两个 YYYY-MM-DD 之间差几天，算不过来给 0 */
export function daysBetween(from: string, to: string): number {
  if (!from || !to) return 0
  const a = Date.parse(`${from}T00:00:00`)
  const b = Date.parse(`${to}T00:00:00`)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0
  return Math.round((b - a) / 86400000)
}

/** 某个品名在历次盘点里最后一次出现的数量和日期 */
export function lastCountMap(counts: CountLike[]): Map<string, { qty: number; date: string }> {
  const sorted = counts.slice().sort((a, b) => a.date.localeCompare(b.date))
  const map = new Map<string, { qty: number; date: string }>()
  for (const c of sorted) {
    for (const l of c.lines || []) {
      if (!l.product) continue
      map.set(priceKey(l.product, l.unit || ''), { qty: num(l.qty), date: c.date })
    }
  }
  return map
}

/** 一张盘点单折成多少钱。missing 是没行情的行数 */
export function countAmount(
  count: CountLike,
  priceMap: Map<string, QuoteLite>
): { amount: number; missing: number } {
  let amount = 0
  let missing = 0
  for (const l of count.lines || []) {
    const hit = priceMap.get(priceKey(l.product, l.unit || ''))
    if (!hit) {
      missing += 1
      continue
    }
    amount += hit.price * num(l.qty)
  }
  return { amount: round2(amount), missing }
}

/** 按品档 + 最近盘点，拼出库存报表的每一行 */
export function buildStockView(
  items: StockItemLike[],
  counts: CountLike[],
  priceMap: Map<string, QuoteLite>,
  today: string
): StockView {
  const last = lastCountMap(counts)
  const rows: StockRow[] = []
  let totalAmount = 0
  let lowCount = 0
  let staleCount = 0
  let missingCount = 0

  for (const it of items) {
    if (!it.product) continue
    const key = priceKey(it.product, it.unit || '')
    const hit = priceMap.get(key)
    const mark = last.get(key)
    const qty = mark ? mark.qty : 0
    const lastDate = mark ? mark.date : ''
    const daysSince = lastDate ? daysBetween(lastDate, today) : -1
    const amount = hit ? round2(hit.price * qty) : 0
    const safetyQty = num(it.safetyQty)
    const low = safetyQty > 0 && qty < safetyQty

    totalAmount += amount
    if (low) lowCount += 1
    if (lastDate && daysSince > 30) staleCount += 1
    if (!hit) missingCount += 1

    rows.push({
      product: it.product,
      unit: it.unit || '',
      safetyQty,
      qty,
      unitPrice: hit ? hit.price : null,
      amount,
      lastDate,
      daysSince,
      low,
      missing: !hit
    })
  }

  return {
    rows,
    totalAmount: round2(totalAmount),
    lowCount,
    staleCount,
    missingCount,
    lastCountDate: counts.length
      ? counts.slice().sort((a, b) => b.date.localeCompare(a.date))[0].date
      : ''
  }
}

/**
 * 最近两期盘点之间倒挤消耗。
 * 不足两期返回 null——只有一次盘点，没法倒挤。
 */
export function buildUsage(
  counts: CountLike[],
  purchases: Array<{ date: string; kind: string; amount: number }>,
  priceMap: Map<string, QuoteLite>,
  itemTotal: number
): UsageView | null {
  const sorted = counts.slice().sort((a, b) => a.date.localeCompare(b.date))
  if (sorted.length < 2) return null

  const first = sorted[sorted.length - 2]
  const last = sorted[sorted.length - 1]
  if (first.date === last.date) return null

  const opening = countAmount(first, priceMap)
  const closing = countAmount(last, priceMap)

  let purchaseAmount = 0
  for (const p of purchases) {
    if (p.kind !== '食材' && p.kind !== '酒水') continue
    if (p.date <= first.date) continue
    if (p.date > last.date) continue
    purchaseAmount += num(p.amount)
  }
  purchaseAmount = round2(purchaseAmount)

  // 只有两张盘点单都盘到的品项，期初期末才都有数、才谈得上真倒挤。
  // 其余品项的进货分不到具体食材（采购单只有金额没有商品名），只能按「全吃掉了」算，
  // 所以倒挤出来的消耗是上限，不是准数——上面那个 bothCount 就是给界面说实话用的。
  const keyOf = (l: StockLineLike): string => priceKey(l.product, l.unit || '')
  const firstKeys = new Set((first.lines || []).map(keyOf).filter((k) => k && k !== '|'))
  const lastKeys = new Set((last.lines || []).map(keyOf).filter((k) => k && k !== '|'))
  const bothCount = [...firstKeys].filter((k) => lastKeys.has(k)).length

  return {
    fromDate: first.date,
    toDate: last.date,
    openingAmount: opening.amount,
    purchaseAmount,
    closingAmount: closing.amount,
    usage: round2(opening.amount + purchaseAmount - closing.amount),
    missingCount: opening.missing + closing.missing,
    days: daysBetween(first.date, last.date),
    bothCount,
    itemTotal
  }
}