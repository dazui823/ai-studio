import { ipcMain } from 'electron'
import { payableBySupplier, readLedger } from './ledger.service'
import { readQuote } from './quote.service'

/**
 * 单据页「供货商」下拉的候选清单。
 *
 * 名字没有独立的主数据表，是从三处冒出来的：进货记录、上期余欠、报价表。
 * 同一家在这些地方拼错一个字就会分家，所以这里按名字合并去重，
 * 顺手把「还欠多少」「最近一次哪天进的」带出去，选的时候有依据。
 */
export interface SupplierOption {
  name: string
  /** 还欠这家多少钱 */
  payable: number
  /** 进过几次货 */
  count: number
  /** 最近一次进货日期 YYYY-MM-DD，没有就是空串 */
  lastDate: string
}

/**
 * 账本里混着一批「不是人也不是店」的支出科目。
 *
 * 导入老账时杂项都塞进了「消耗」这一类，供货商那一栏写的就是「电费」「工资」。
 * 它们出现在单据页下拉里纯属添乱，选错了钱就记到科目头上。
 * 认名字比认品类准——这些词当供货商名没意义，直接挡掉。
 */
const NOT_SUPPLIER = new Set([
  '工资',
  '房租',
  '电费',
  '水费',
  '电话费',
  '网费',
  '宽带费',
  '燃气费',
  '煤气费',
  '取暖费',
  '营销费用',
  '推广费',
  '广告费',
  '利息',
  '手续费',
  '税费',
  '税金',
  '维修费',
  '运费',
  '低值易耗',
  '办公费',
  '差旅费',
  '备用金',
  '杂费',
  '其它',
  '其他'
])

/** 进得了货的品类。工资是按人发的，不算进货。 */
const STOCK_KINDS = new Set(['食材', '酒水', '餐具', '消耗'])

function isSupplierName(name: string): boolean {
  const n = name.trim()
  return n.length > 0 && !NOT_SUPPLIER.has(n)
}

export async function listSupplierOptions(): Promise<SupplierOption[]> {
  const data = await readLedger()
  const map = new Map<string, SupplierOption>()

  const ensure = (raw: string): SupplierOption | null => {
    if (!isSupplierName(raw)) return null
    const name = raw.trim()
    let row = map.get(name)
    if (!row) {
      row = { name, payable: 0, count: 0, lastDate: '' }
      map.set(name, row)
    }
    return row
  }

  // 欠款：只算进得了货的品类。工资那类不欠、也不该在这里露头
  for (const r of payableBySupplier(data)) {
    if (!STOCK_KINDS.has(r.kind)) continue
    const row = ensure(r.supplier)
    if (row) row.payable += r.payable
  }

  for (const p of data.purchases) {
    if (!STOCK_KINDS.has(p.kind)) continue
    const row = ensure(p.supplier)
    if (!row) continue
    row.count += 1
    if (p.date > row.lastDate) row.lastDate = p.date
  }

  // 只有上期余欠、还没进过货的，也得能选到
  for (const o of data.openings) {
    if (!STOCK_KINDS.has(o.kind)) continue
    ensure(o.supplier)
  }

  // 报价表里记过供货商但还没进过货的，头一次选也能直接挑
  try {
    const q = await readQuote()
    for (const it of q.items) ensure(it.supplier)
  } catch {
    /* 报价表读不出来不能挡住进货 */
  }

  const rows = Array.from(map.values()).map((r) => ({
    ...r,
    payable: Math.round(r.payable * 100) / 100
  }))

  // 最近进过货的排前面；都没进过的按欠款多少排
  rows.sort((a, b) => {
    if (a.lastDate !== b.lastDate) return a.lastDate < b.lastDate ? 1 : -1
    return Math.abs(b.payable) - Math.abs(a.payable)
  })
  return rows
}

export function registerBillSupplierIpc(): void {
  ipcMain.handle('bill:supplier-options', async () => listSupplierOptions())
}