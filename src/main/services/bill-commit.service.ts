import { ipcMain } from 'electron'
import { appendPurchases, readLedger } from './ledger.service'
import type { PayKind } from './ledger.service'
import { saveQuote } from './quote.service'
import { saveStockIn } from './stock.service'

/**
 * 单据分发写入（3.1-M24）
 *
 * 一张单据认完、人核对完，点确认，一次性往三处写：
 *   账本  —— 进货金额，同日同供货商累加（appendPurchases 的语义）
 *   报价表 —— 每行一条报价，留历史不覆盖
 *   库存  —— 一张入库单，明细带数量
 *
 * 为什么三处分开 try：三个是三个 json 文件，做不到事务。
 * 宁可「账本写成了、报价第 3 行失败」，也不要整单回滚让人重录一遍。
 * 所以每一步单独捕获，结果里说清楚哪成哪败。
 */

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export interface BillCommitLine {
  name: string
  /** 规格，比如 20L / 25kg*10袋。报价表按「品名 + 单位 + 规格」成组比价，空着就成不了组 */
  spec?: string
  qty: number | null
  unit: string
  price: number | null
  amount: number | null
  /** 这一行自己的品类；留空就跟整单的 kind。一张单里既有食材又有酒水时用 */
  kind?: string
}

export interface BillCommitInput {
  supplier: string
  date: string
  kind: PayKind
  lines: BillCommitLine[]
  /** 单据合计；null 就按明细相加 */
  total: number | null
  toLedger: boolean
  toQuote: boolean
  toStock: boolean
}

export interface BillCommitResult {
  ledger: {
    amount: number
    /** 这天这家原来就有记录，本次是累加 */
    merged: boolean
    beforeAmount: number
    afterAmount: number
    /** 跨品类时按品类分了几笔，单品类只有一个元素 */
    parts: Array<{ kind: PayKind; amount: number }>
  } | null
  quote: { added: number; skipped: string[] } | null
  stock: { lines: number; amount: number; skipped: string[] } | null
  warnings: string[]
  errors: string[]
}

const PAY_KINDS = ['食材', '酒水', '餐具', '消耗']

/** 行上没写品类就跟整单；写了不认识的也跟整单，宁可错在保守这头 */
function lineKind(l: BillCommitLine, fallback: PayKind): PayKind {
  const k = (l.kind || '').trim()
  return PAY_KINDS.includes(k) ? (k as PayKind) : fallback
}

/** 单价：单据上有就用，没有就用 金额÷数量 */
function linePrice(l: BillCommitLine): number | null {
  if (l.price !== null && l.price > 0) return l.price
  if (l.amount !== null && l.qty !== null && l.qty > 0) return round2(l.amount / l.qty)
  return null
}

function lineAmount(l: BillCommitLine): number | null {
  if (l.amount !== null) return l.amount
  const p = linePrice(l)
  if (p !== null && l.qty !== null) return round2(p * l.qty)
  return null
}

/**
 * 把整单合计分到各品类：单品类全给它；多品类按明细金额比例分，
 * 最后一组吃掉取整误差，保证几笔加起来正好等于合计——账本总额不能凭空多出或少掉一分。
 */
function splitAmount(groups: Array<{ sum: number }>, total: number, sumAll: number): number[] {
  if (groups.length === 1) return [total]
  if (sumAll <= 0) {
    const avg = round2(total / groups.length)
    const out = groups.map(() => avg)
    out[out.length - 1] = round2(total - avg * (groups.length - 1))
    return out
  }
  const out: number[] = []
  let left = total
  groups.forEach((g, i) => {
    if (i === groups.length - 1) {
      out.push(round2(left))
      return
    }
    const v = round2((total * g.sum) / sumAll)
    left = round2(left - v)
    out.push(v)
  })
  return out
}

export async function commitBill(input: BillCommitInput): Promise<BillCommitResult> {
  const supplier = (input.supplier || '').trim()
  const date = (input.date || '').trim()
  const lines = (Array.isArray(input.lines) ? input.lines : []).filter((l) => (l.name || '').trim())

  if (!supplier) throw new Error('供货商还空着，先填上再写')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日期没填对，要 2026-12-08 这种')
  if (lines.length === 0) throw new Error('一行明细都没有，没什么可写的')
  if (!input.toLedger && !input.toQuote && !input.toStock) throw new Error('三处一个都没勾')

  const sumAll = round2(lines.reduce((s, l) => s + (lineAmount(l) ?? 0), 0))
  const amount = input.total !== null ? round2(input.total) : sumAll

  const result: BillCommitResult = {
    ledger: null,
    quote: null,
    stock: null,
    warnings: [],
    errors: []
  }

  if (input.total !== null && Math.abs(sumAll - amount) > 0.01) {
    result.warnings.push(
      `明细加起来 ${sumAll.toFixed(2)}，单据合计 ${amount.toFixed(2)}，账本按合计记`
    )
  }

  /* ---------- 1. 账本：进货金额（跨品类分几笔，总额守恒） ---------- */
  if (input.toLedger) {
    if (amount <= 0) {
      result.errors.push('账本没写：金额是 0')
    } else {
      // 先按品类聚一下：一张单可能既有食材又有酒水
      const groups = new Map<PayKind, { sum: number; count: number }>()
      for (const l of lines) {
        const k = lineKind(l, input.kind)
        const g = groups.get(k) ?? { sum: 0, count: 0 }
        g.sum = round2(g.sum + (lineAmount(l) ?? 0))
        g.count += 1
        groups.set(k, g)
      }
      const keys = [...groups.keys()]
      const amounts = splitAmount(
        keys.map((k) => groups.get(k)!),
        amount,
        sumAll
      )
      const parts = keys.map((k, i) => ({
        kind: k,
        amount: amounts[i],
        count: groups.get(k)!.count
      }))

      try {
        const data = await readLedger()
        // 口径跟界面上的「这天已有」一致：这家这天的全部品类，不是只有本次涉及的
        const sameDay = data.purchases.filter((p) => p.date === date && p.supplier === supplier)
        const before = round2(sameDay.reduce((s, p) => s + p.amount, 0))
        const beforeInParts = round2(
          sameDay.filter((p) => parts.some((x) => x.kind === p.kind)).reduce((s, p) => s + p.amount, 0)
        )

        // 必须串行：appendPurchases 是读-改-写，并行会互相覆盖
        let afterTouched = 0
        for (const part of parts) {
          const [row] = await appendPurchases([
            {
              date,
              kind: part.kind,
              supplier,
              amount: part.amount,
              note: `单据识别 ${part.count} 项`
            }
          ])
          afterTouched = round2(afterTouched + (row?.amount ?? part.amount))
        }
        const afterAmount = round2(before - beforeInParts + afterTouched)

        result.ledger = {
          amount,
          merged: before > 0,
          beforeAmount: before,
          afterAmount,
          parts: parts.map((p) => ({ kind: p.kind, amount: p.amount }))
        }
      } catch (e) {
        result.errors.push('账本没写进去：' + msg(e))
      }
    }
  }

  /* ---------- 2. 库存：入库单 ---------- */
  if (input.toStock) {
    const skipped: string[] = []
    const stockLines: Array<{
      product: string
      unit: string
      qty: number
      price: number
      amount: number
    }> = []

    for (const l of lines) {
      const product = l.name.trim()
      if (l.qty === null || l.qty <= 0) {
        skipped.push(`${product}：没数量`)
        continue
      }
      const price = linePrice(l) ?? 0
      stockLines.push({
        product,
        unit: (l.unit || '').trim(),
        qty: l.qty,
        price,
        amount: lineAmount(l) ?? round2(price * l.qty)
      })
    }

    if (stockLines.length === 0) {
      result.stock = { lines: 0, amount: 0, skipped }
      result.warnings.push('一行数量都没有，库存没入')
    } else {
      try {
        await saveStockIn({
          date,
          supplier,
          source: '单据',
          lines: stockLines,
          note: `单据识别，整单 ${amount.toFixed(2)} 元`
        })
        result.stock = {
          lines: stockLines.length,
          amount: round2(stockLines.reduce((s, l) => s + l.amount, 0)),
          skipped
        }
      } catch (e) {
        result.errors.push('库存没入上：' + msg(e))
      }
    }
  }

  /* ---------- 3. 报价表：每行一条价 ---------- */
  if (input.toQuote) {
    const skipped: string[] = []
    let added = 0
    for (const l of lines) {
      const name = l.name.trim()
      const price = linePrice(l)
      if (price === null || price <= 0) {
        skipped.push(`${name}：算不出单价`)
        continue
      }
      try {
        await saveQuote({
          name,
          // 报价表是九类食材口径，跟账本 PayKind 不是一套：
          // 只有酒水能一一对上，其余交给 saveQuote 的 guess 去猜，别硬塞
          category: lineKind(l, input.kind) === '酒水' ? '酒水饮料' : '',
          unit: (l.unit || '').trim(),
          spec: (l.spec || '').trim(),
          supplier,
          price,
          date,
          note: '单据识别'
        })
        added += 1
      } catch (e) {
        skipped.push(`${name}：${msg(e)}`)
      }
    }
    result.quote = { added, skipped }
  }

  if (result.ledger?.merged) {
    result.warnings.push(
      `这天这家原来记过 ¥${result.ledger.beforeAmount.toFixed(2)}，加上这笔变成 ¥${result.ledger.afterAmount.toFixed(2)}`
    )
  }

  return result
}

export function registerBillCommitIpc(): void {
  ipcMain.handle('bill:commit', async (_e, input: BillCommitInput) => commitBill(input))
}