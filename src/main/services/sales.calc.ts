/**
 * 销售看板计算内核（3.1-M10）
 *
 * 只认收银机后台「菜品综合统计」这一种表：
 *   第 1 行标题、第 2 行带「营业日期【2026/12/14-2026/12/14】」、
 *   第 3 行表头、之后是明细、最后一行合计。
 *
 * 这里不碰文件系统、不碰 electron：传二维数组进来，出结构化结果，方便单独验证。
 */

export interface SalesLine {
  name: string
  /** 销售数量，收银机已经扣掉退菜 */
  qty: number
  orderedQty: number
  refundQty: number
  giftQty: number
  /** 销售额（折前） */
  amount: number
  /** 菜品收入（折后，扣了优惠） */
  income: number
  discount: number
  /** 餐具、打包盒这类，不算菜 */
  nonFood: boolean
}

export interface ParsedSales {
  /** YYYY-MM-DD */
  date: string
  dateEnd: string
  /** 导出的是区间而不是单日 */
  isRange: boolean
  lines: SalesLine[]
  totalQty: number
  /** 剔除餐具打包盒之后的份数 */
  foodQty: number
  totalAmount: number
  totalIncome: number
  refundQty: number
  giftQty: number
}

export interface ParseResult {
  ok: boolean
  error?: string
  data?: ParsedSales
}

/** 这些东西卖出去不收料，别算进菜品份数 */
const NON_FOOD_WORDS = ['餐具', '打包盒', '餐盒', '住宿', '纸巾', '开瓶费', '服务费', '配送费']

export function isNonFood(name: string): boolean {
  return NON_FOOD_WORDS.some((w) => name.includes(w))
}

function num(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  if (typeof v === 'string') {
    const s = v.replace(/[,\s¥￥]/g, '').trim()
    if (!s || s === '--' || s === '-') return 0
    const n = Number(s)
    return Number.isFinite(n) ? n : 0
  }
  return 0
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v).trim()
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100
}

const DATE_RE = /营业日期\s*【\s*(\d{4})[/-](\d{1,2})[/-](\d{1,2})\s*[-~—至]\s*(\d{4})[/-](\d{1,2})[/-](\d{1,2})\s*】/

/**
 * 解析收银机「菜品综合统计」。容忍表头列的位置变化，按列名找，
 * 所以只要列名不改，收银机升级了也能吃。
 */
export function parseSummary(rows: unknown[][]): ParseResult {
  if (!Array.isArray(rows) || rows.length < 4) {
    return { ok: false, error: '表里行数不够，不像收银机的菜品综合统计' }
  }

  // 1) 营业日期：只认第 2 行那串，不看文件名（文件名里的是导出时间）
  let date = ''
  let dateEnd = ''
  for (let i = 0; i < Math.min(rows.length, 6); i++) {
    const line = (rows[i] || []).map(str).join(' ')
    const m = line.match(DATE_RE)
    if (m) {
      date = `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`
      dateEnd = `${m[4]}-${pad(Number(m[5]))}-${pad(Number(m[6]))}`
      break
    }
  }
  if (!date) {
    return { ok: false, error: '没找到「营业日期【2026/12/14-2026/12/14】」这一行，导出时别把表头裁掉' }
  }

  // 2) 表头行：含「菜品名称」「销售数量」的那一行
  let headRow = -1
  for (let i = 0; i < Math.min(rows.length, 8); i++) {
    const cells = (rows[i] || []).map(str)
    if (cells.includes('菜品名称') && cells.includes('销售数量')) {
      headRow = i
      break
    }
  }
  if (headRow < 0) {
    return { ok: false, error: '没找到「菜品名称 / 销售数量」表头行' }
  }

  const head = (rows[headRow] || []).map(str)
  const col = (names: string[]): number => {
    for (const n of names) {
      const i = head.indexOf(n)
      if (i >= 0) return i
    }
    return -1
  }

  const cName = col(['菜品名称'])
  const cQty = col(['销售数量'])
  const cOrdered = col(['点菜数量'])
  const cRefund = col(['退菜数量'])
  const cGift = col(['赠菜数量'])
  const cAmount = col(['销售额(元)', '销售额（元）', '销售额'])
  const cIncome = col(['菜品收入(元)', '菜品收入（元）', '菜品收入'])
  const cDiscount = col(['优惠金额(元)', '优惠金额（元）', '优惠金额'])

  if (cName < 0 || cQty < 0) {
    return { ok: false, error: '表头里没有「菜品名称」或「销售数量」列' }
  }

  // 3) 明细：跳过合计行和全 0 行
  const lines: SalesLine[] = []
  for (let i = headRow + 1; i < rows.length; i++) {
    const r = rows[i] || []
    const name = str(r[cName])
    if (!name) continue
    if (name === '合计' || name === '总计') continue

    const qty = num(r[cQty])
    const amount = cAmount >= 0 ? num(r[cAmount]) : 0
    const income = cIncome >= 0 ? num(r[cIncome]) : amount
    if (qty === 0 && amount === 0 && income === 0) continue

    lines.push({
      name,
      qty,
      orderedQty: cOrdered >= 0 ? num(r[cOrdered]) : qty,
      refundQty: cRefund >= 0 ? num(r[cRefund]) : 0,
      giftQty: cGift >= 0 ? num(r[cGift]) : 0,
      amount,
      income,
      discount: cDiscount >= 0 ? num(r[cDiscount]) : 0,
      nonFood: isNonFood(name)
    })
  }

  if (lines.length === 0) {
    return { ok: false, error: '表里一条卖出去的东西都没有，是不是导出成空的了' }
  }

  // 4) 汇总
  let totalQty = 0
  let foodQty = 0
  let totalAmount = 0
  let totalIncome = 0
  let refundQty = 0
  let giftQty = 0
  for (const l of lines) {
    totalQty += l.qty
    if (!l.nonFood) foodQty += l.qty
    totalAmount += l.amount
    totalIncome += l.income
    refundQty += l.refundQty
    giftQty += l.giftQty
  }

  return {
    ok: true,
    data: {
      date,
      dateEnd,
      isRange: date !== dateEnd,
      lines,
      totalQty: round2(totalQty),
      foodQty: round2(foodQty),
      totalAmount: round2(totalAmount),
      totalIncome: round2(totalIncome),
      refundQty: round2(refundQty),
      giftQty: round2(giftQty)
    }
  }
}

/** 销量榜：按份数排，同份数按金额 */
export function topLines(lines: SalesLine[], n = 10): SalesLine[] {
  return lines
    .slice()
    .sort((a, b) => b.qty - a.qty || b.income - a.income)
    .slice(0, n)
}

/** 单均价：一份平均卖多少钱 */
export function avgPrice(income: number, qty: number): number {
  if (qty <= 0) return 0
  return round2(income / qty)
}

/** 退菜率：退掉的份数占点菜份数的比例 */
export function refundRate(orderedQty: number, refundQty: number): number {
  if (orderedQty <= 0) return 0
  return Math.round((refundQty / orderedQty) * 1000) / 10
}