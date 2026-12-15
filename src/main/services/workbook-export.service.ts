import { ipcMain, dialog } from 'electron'
import ExcelJS from 'exceljs'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { resolveDbDir } from './paths'
import { reportError } from './logger.service'
import { getActiveProjectFolder } from './db.service'

/**
 * 整本工作簿导出（3.1-M12 第①步：只出,不入）
 *
 * 为什么先做导出：库存 / 菜品 / 薪酬这些板块原本没有 Excel 模板，
 * 手头没表就没法导。先按板块生成一整本，填完再谈导入。
 *
 * 12 张表，每张都冻结首行 —— 行一多，翻着看没冻结就得来回滚。
 * 只读 db/*.json，不改任何东西；文件位置由用户自己选。
 */

type Row = Record<string, unknown>

interface LedgerFile {
  sales: Row[]
  purchases: Row[]
  openings: Row[]
  quotes: Row[]
  loans: Row[]
}
interface QuoteFile {
  items: Row[]
}
interface DishFile {
  items: Row[]
}
interface StockFile {
  items: Row[]
  counts: Row[]
}
interface SalesFile {
  days: Row[]
}
interface SalaryFile {
  employees: Row[]
}

async function readJson<T>(name: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(join(resolveDbDir(), name), 'utf-8')
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

const num = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v))

/** 建一张带冻结首行、表头底色的表 */
function sheetOf(
  wb: ExcelJS.Workbook,
  name: string,
  cols: { header: string; width: number }[]
): ExcelJS.Worksheet {
  const ws = wb.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: 1 }]
  })
  ws.columns = cols.map((c) => ({ header: c.header, width: c.width }))
  const head = ws.getRow(1)
  head.font = { bold: true }
  head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF3EF' } }
  head.alignment = { vertical: 'middle' }
  return ws
}

/** 金额列统一两位小数 */
function moneyCell(ws: ExcelJS.Worksheet, rowCount: number, col: number): void {
  for (let r = 2; r <= rowCount + 1; r++) {
    ws.getCell(r, col).numFmt = '0.00'
  }
}

export interface ExportResult {
  ok: boolean
  canceled?: boolean
  file?: string
  sheets?: number
  rows?: number
  error?: string
}

export async function exportWorkbook(): Promise<ExportResult> {
  try {
    const [ledger, quote, dish, stock, sales, salary] = await Promise.all([
      readJson<LedgerFile>('ledger.json', { sales: [], purchases: [], openings: [], quotes: [], loans: [] }),
      readJson<QuoteFile>('quote.json', { items: [] }),
      readJson<DishFile>('dish.json', { items: [] }),
      readJson<StockFile>('stock.json', { items: [], counts: [] }),
      readJson<SalesFile>('sales.json', { days: [] }),
      readJson<SalaryFile>('salary.json', { employees: [] })
    ])

    const wb = new ExcelJS.Workbook()
    wb.creator = '亿嘉酒店经营工作台'
    wb.created = new Date()

    let totalRows = 0

    // ---------- 1. 收入日报 ----------
    {
      const ws = sheetOf(wb, '收入日报', [
        { header: '日期', width: 12 },
        { header: '餐饮', width: 11 },
        { header: '住宿', width: 11 },
        { header: '宴会', width: 11 },
        { header: '招待', width: 11 },
        { header: '其他费用', width: 11 },
        { header: '优惠抹零', width: 11 },
        { header: '进账-微信', width: 11 },
        { header: '进账-支付宝', width: 12 },
        { header: '进账-现金', width: 11 },
        { header: '出账-微信', width: 11 },
        { header: '出账-支付宝', width: 12 },
        { header: '出账-现金', width: 11 },
        { header: '余额-微信', width: 11 },
        { header: '余额-支付宝', width: 12 },
        { header: '余额-现金', width: 11 },
        { header: '来源', width: 10 },
        { header: '备注', width: 20 }
      ])
      const list = [...ledger.sales].sort((a, b) => str(a.date).localeCompare(str(b.date)))
      const m3 = (v: unknown): [number, number, number] => {
        const o = (v ?? {}) as Row
        return [num(o.wechat), num(o.alipay), num(o.cash)]
      }
      for (const s of list) {
        const inn = m3(s.inflow)
        const out = m3(s.outflow)
        const bal = m3(s.balance)
        ws.addRow([
          str(s.date),
          num(s.dining),
          num(s.lodging),
          num(s.banquet),
          num(s.hospitality),
          num(s.feeOther),
          num(s.discount),
          ...inn,
          ...out,
          ...bal,
          str(s.source),
          str(s.note)
        ])
      }
      for (let c = 2; c <= 16; c++) moneyCell(ws, list.length, c)
      totalRows += list.length
    }

    // ---------- 2. 支出明细 ----------
    {
      const ws = sheetOf(wb, '支出明细', [
        { header: '日期', width: 12 },
        { header: '类型', width: 10 },
        { header: '供货商', width: 18 },
        { header: '商品', width: 16 },
        { header: '小类', width: 14 },
        { header: '金额', width: 12 },
        { header: '结算', width: 12 },
        { header: '备注', width: 20 },
        { header: '来源', width: 10 }
      ])
      const list = [...ledger.purchases].sort((a, b) => str(a.date).localeCompare(str(b.date)))
      for (const p of list) {
        ws.addRow([
          str(p.date),
          str(p.kind),
          str(p.supplier),
          str(p.product),
          str(p.subKind),
          num(p.amount),
          num(p.settle),
          str(p.note),
          str(p.source)
        ])
      }
      moneyCell(ws, list.length, 6)
      moneyCell(ws, list.length, 7)
      totalRows += list.length
    }

    // ---------- 3. 上月余欠 ----------
    {
      const ws = sheetOf(wb, '上月余欠', [
        { header: '月份', width: 12 },
        { header: '类型', width: 10 },
        { header: '供货商', width: 18 },
        { header: '金额', width: 12 }
      ])
      const list = [...ledger.openings].sort(
        (a, b) => str(a.month).localeCompare(str(b.month)) || str(a.supplier).localeCompare(str(b.supplier), 'zh')
      )
      for (const o of list) ws.addRow([str(o.month), str(o.kind), str(o.supplier), num(o.amount)])
      moneyCell(ws, list.length, 4)
      totalRows += list.length
    }

    // ---------- 4. 报价 ----------
    {
      const ws = sheetOf(wb, '报价', [
        { header: '品名', width: 20 },
        { header: '单位', width: 9 },
        { header: '规格', width: 14 },
        { header: '分类', width: 12 },
        { header: '供货商', width: 14 },
        { header: '价格', width: 11 },
        { header: '原始价', width: 11 },
        { header: '报价日', width: 12 },
        { header: '含运费', width: 9 },
        { header: '备注', width: 18 },
        { header: '来源', width: 14 }
      ])
      let n = 0
      for (const q of quote.items) {
        ws.addRow([
          str(q.name),
          str(q.unit),
          str(q.spec),
          '',
          str(q.supplier),
          num(q.price),
          '',
          str(q.date),
          q.freight ? '是' : '否',
          str(q.note),
          '食材报价表'
        ])
        n++
      }
      for (const q of ledger.quotes) {
        ws.addRow([
          str(q.product),
          str(q.unit),
          str(q.spec),
          str(q.category),
          '',
          num(q.price),
          str(q.rawPrice),
          '',
          '',
          '',
          '支出表导入'
        ])
        n++
      }
      moneyCell(ws, n, 6)
      moneyCell(ws, n, 7)
      totalRows += n
    }

    // ---------- 5. 库存品档 ----------
    {
      const ws = sheetOf(wb, '库存品档', [
        { header: '品名', width: 22 },
        { header: '单位', width: 9 },
        { header: '安全库存', width: 11 }
      ])
      for (const it of stock.items) ws.addRow([str(it.product), str(it.unit), num(it.safetyQty)])
      moneyCell(ws, stock.items.length, 3)
      totalRows += stock.items.length
    }

    // ---------- 6. 盘点单 ----------
    {
      const ws = sheetOf(wb, '盘点单', [
        { header: '盘点日', width: 12 },
        { header: '品名', width: 22 },
        { header: '单位', width: 9 },
        { header: '数量', width: 11 },
        { header: '盘点单备注', width: 22 }
      ])
      let n = 0
      const counts = [...stock.counts].sort((a, b) => str(a.date).localeCompare(str(b.date)))
      for (const c of counts) {
        const lines = Array.isArray(c.lines) ? (c.lines as Row[]) : []
        for (const l of lines) {
          ws.addRow([str(c.date), str(l.product), str(l.unit), num(l.qty), str(c.note)])
          n++
        }
      }
      moneyCell(ws, n, 4)
      totalRows += n
    }

    // ---------- 7. 菜品 ----------
    {
      const ws = sheetOf(wb, '菜品', [
        { header: '分类', width: 12 },
        { header: '菜名', width: 20 },
        { header: '售价', width: 10 },
        { header: '辅料成本', width: 11 },
        { header: '调料成本', width: 11 },
        { header: '燃料成本', width: 11 },
        { header: '用料项数', width: 10 },
        { header: '备注', width: 20 }
      ])
      for (const d of dish.items) {
        const lines = Array.isArray(d.lines) ? (d.lines as Row[]) : []
        ws.addRow([
          str(d.category),
          str(d.name),
          num(d.price),
          num(d.auxCost),
          num(d.seasoningCost),
          num(d.fuelCost),
          lines.length,
          str(d.note)
        ])
      }
      moneyCell(ws, dish.items.length, 3)
      moneyCell(ws, dish.items.length, 4)
      moneyCell(ws, dish.items.length, 5)
      moneyCell(ws, dish.items.length, 6)
      totalRows += dish.items.length
    }

    // ---------- 8. 菜品用料 ----------
    {
      const ws = sheetOf(wb, '菜品用料', [
        { header: '菜名', width: 20 },
        { header: '用料', width: 22 },
        { header: '单位', width: 9 },
        { header: '用量', width: 11 }
      ])
      let n = 0
      for (const d of dish.items) {
        const lines = Array.isArray(d.lines) ? (d.lines as Row[]) : []
        for (const l of lines) {
          ws.addRow([str(d.name), str(l.product), str(l.unit), num(l.qty)])
          n++
        }
      }
      moneyCell(ws, n, 4)
      totalRows += n
    }

    // ---------- 9. 销售日报 ----------
    {
      const ws = sheetOf(wb, '销售日报', [
        { header: '日期', width: 12 },
        { header: '菜品', width: 24 },
        { header: '份数', width: 9 },
        { header: '点菜', width: 9 },
        { header: '退菜', width: 9 },
        { header: '赠菜', width: 9 },
        { header: '金额', width: 11 },
        { header: '实收', width: 11 },
        { header: '让利', width: 11 },
        { header: '非菜品', width: 9 }
      ])
      let n = 0
      const days = [...sales.days].sort((a, b) => str(a.date).localeCompare(str(b.date)))
      for (const d of days) {
        const lines = Array.isArray(d.lines) ? (d.lines as Row[]) : []
        for (const l of lines) {
          ws.addRow([
            str(d.date),
            str(l.name),
            num(l.qty),
            num(l.orderedQty),
            num(l.refundQty),
            num(l.giftQty),
            num(l.amount),
            num(l.income),
            num(l.discount),
            l.nonFood ? '是' : ''
          ])
          n++
        }
      }
      moneyCell(ws, n, 7)
      moneyCell(ws, n, 8)
      moneyCell(ws, n, 9)
      totalRows += n
    }

    // ---------- 10. 员工与工资 ----------
    {
      const cols = [
        { header: '姓名', width: 12 },
        { header: '部门', width: 10 },
        { header: '岗位', width: 12 },
        { header: '计薪方式', width: 11 },
        { header: '底薪', width: 11 },
        { header: '日薪', width: 10 },
        { header: '状态', width: 9 }
      ]
      for (let m = 1; m <= 12; m++) cols.push({ header: `${m}月出勤`, width: 10 })
      cols.push({ header: '备注', width: 20 })
      const ws = sheetOf(wb, '员工与工资', cols)
      for (const e of salary.employees) {
        const months = Array.isArray(e.months) ? (e.months as unknown[]) : []
        const cells: (string | number)[] = [
          str(e.name),
          str(e.dept),
          str(e.post),
          str(e.mode),
          num(e.base),
          num(e.dayRate),
          str(e.status)
        ]
        for (let m = 0; m < 12; m++) {
          const v = months[m]
          cells.push(v === null || v === undefined || v === '' ? '' : num(v))
        }
        cells.push(str(e.note))
        ws.addRow(cells)
      }
      moneyCell(ws, salary.employees.length, 5)
      moneyCell(ws, salary.employees.length, 6)
      totalRows += salary.employees.length
    }

    // ---------- 11. 贷款 ----------
    {
      const ws = sheetOf(wb, '贷款', [
        { header: '日期', width: 12 },
        { header: '类型', width: 10 },
        { header: '出借方/收款方', width: 20 },
        { header: '金额', width: 12 },
        { header: '备注', width: 24 }
      ])
      const list = [...ledger.loans].sort((a, b) => str(a.date).localeCompare(str(b.date)))
      for (const l of list) {
        ws.addRow([str(l.date), str(l.type), str(l.lender), num(l.amount), str(l.note)])
      }
      moneyCell(ws, list.length, 4)
      totalRows += list.length
    }

    // ---------- 12. 供货商汇总 ----------
    {
      const ws = sheetOf(wb, '供货商汇总', [
        { header: '供货商', width: 20 },
        { header: '食材', width: 12 },
        { header: '酒水', width: 12 },
        { header: '消耗', width: 12 },
        { header: '工资', width: 12 },
        { header: '餐具', width: 12 },
        { header: '其他', width: 12 },
        { header: '合计', width: 12 },
        { header: '已付', width: 12 },
        { header: '未付', width: 12 }
      ])
      const map = new Map<string, { 食材: number; 酒水: number; 消耗: number; 工资: number; 餐具: number; 其他: number; 合计: number; 已付: number }>()
      for (const p of ledger.purchases) {
        const name = str(p.supplier) || '(未填)'
        const cur =
          map.get(name) ?? { 食材: 0, 酒水: 0, 消耗: 0, 工资: 0, 餐具: 0, 其他: 0, 合计: 0, 已付: 0 }
        const kind = str(p.kind)
        if (kind === '食材' || kind === '酒水' || kind === '消耗' || kind === '工资' || kind === '餐具') {
          cur[kind] += num(p.amount)
        } else {
          cur.其他 += num(p.amount)
        }
        cur.合计 += num(p.amount)
        cur.已付 += num(p.settle)
        map.set(name, cur)
      }
      const rows = [...map.entries()].sort((a, b) => b[1].合计 - a[1].合计)
      for (const [name, v] of rows) {
        ws.addRow([
          name,
          v.食材,
          v.酒水,
          v.消耗,
          v.工资,
          v.餐具,
          v.其他,
          v.合计,
          v.已付,
          Number((v.合计 - v.已付).toFixed(2))
        ])
      }
      for (const c of [2, 3, 4, 5, 6, 7, 8, 9, 10]) moneyCell(ws, rows.length, c)
      totalRows += rows.length
    }

    // ---------- 选位置并写盘 ----------
    const now = new Date()
    const p2 = (n: number): string => String(n).padStart(2, '0')
    const stamp = `${now.getFullYear()}${p2(now.getMonth() + 1)}${p2(now.getDate())}-${p2(now.getHours())}${p2(now.getMinutes())}`

    // AIJIA_EXPORT_PATH 只给无人值守自测用，正常使用不设这个变量就走弹窗
    let target = process.env.AIJIA_EXPORT_PATH ?? ''
    if (!target) {
      // 当前项目绑了文件夹就默认存那儿，没绑退回桌面
      const projFolder = await getActiveProjectFolder()
      const baseDir = projFolder || join(process.env.USERPROFILE ?? '', 'Desktop')
      const res = await dialog.showSaveDialog({
        title: '导出整本工作簿',
        defaultPath: join(baseDir, `亿嘉酒店工作台_${stamp}.xlsx`),
        filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
      })
      if (res.canceled || !res.filePath) return { ok: false, canceled: true }
      target = res.filePath
    }

    await wb.xlsx.writeFile(target)
    return { ok: true, file: target, sheets: wb.worksheets.length, rows: totalRows }
  } catch (err) {
    void reportError('workbook-export', err)
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      error: /EBUSY|EPERM|EACCES/i.test(msg) ? '目标文件正被 Excel / WPS 打开，先关掉再导' : msg
    }
  }
}

export function registerWorkbookIpc(): void {
  ipcMain.handle('workbook:export', async (): Promise<ExportResult> => exportWorkbook())
}