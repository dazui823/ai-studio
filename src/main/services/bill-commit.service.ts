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
  qty: number | null
  unit: string
  price: number | null
  amount: number | null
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
  } | null
  quote: { added: number; skipped: string[] } | null
  stock: { lines: number; amount: number; skipped: string[] } | null
  warnings: string[]
  errors: string[]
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

  /* ---------- 1. 账本：进货金额 ---------- */
  if (input.toLedger) {
    if (amount <= 0) {
      result.errors.push('账本没写：金额是 0')
    } else {
      try {
        const data = await readLedger()
        const before = round2(
          data.purchases
            .filter((p) => p.date === date && p.kind === input.kind && p.supplier === supplier)
            .reduce((s, p) => s + p.amount, 0)
        )
        const [row] = await appendPurchases([
          {
            date,
            kind: input.kind,
            supplier,
            amount,
            note: `单据识别 ${lines.length} 项`
          }
        ])
        result.ledger = {
          amount,
          merged: before > 0,
          beforeAmount: before,
          afterAmount: row?.amount ?? amount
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
          unit: (l.unit || '').trim(),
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