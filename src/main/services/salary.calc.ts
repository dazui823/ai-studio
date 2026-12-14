/**
 * 薪酬计算内核（纯函数，不碰 IO）
 *
 * 规则来自「工资表-2026年度.xlsx / 0-说明」：
 *   月薪制   应发 = ROUND(基本工资 + (标准公休 − 当月公休) × 基本工资 ÷ 月计薪天数, 0)
 *            公休少于 2 天按日薪补发，等于 2 天发基本工资，多于 2 天按日薪扣减
 *   日薪制   应发 = ROUND(日薪标准 × 当月出勤, 0)
 *   固定月薪 有登记就发全额，不按公休扣补
 *   留空     = 当月无数据 → 返回 null，不按 0 算，不进合计
 */

export type SalaryMode = '月薪制' | '日薪制' | '固定月薪'

export const SALARY_MODES: SalaryMode[] = ['月薪制', '日薪制', '固定月薪']

export interface Employee {
  id: string
  name: string
  dept: string
  post: string
  mode: SalaryMode
  /** 基本工资（元/月），月薪制和固定月薪用 */
  base: number
  /** 日薪标准（元/天），日薪制用 */
  dayRate: number
  status: '在职' | '已离职'
  /** 登记口径提示，显示在登记表头 */
  note?: string
  /**
   * 12 个月登记，长度恒为 12。
   * 月薪制填公休天数、日薪制填出勤天数、固定月薪填 1。
   * null = 当月无数据。
   */
  months: (number | null)[]
}

export interface SalaryParams {
  /** 月计薪天数，默认 30 */
  dayStd: number
  /** 月标准公休天数，默认 2 */
  restStd: number
}

export const DEFAULT_PARAMS: SalaryParams = { dayStd: 30, restStd: 2 }

export const MONTH_LABELS = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月']

/** Excel ROUND 语义：四舍五入，.5 远离零 */
export function round0(n: number): number {
  if (!Number.isFinite(n)) return 0
  return n < 0 ? -Math.round(-n) : Math.round(n)
}

/** 这一格该填什么 */
export function dutyLabel(mode: SalaryMode): string {
  if (mode === '月薪制') return '公休天数'
  if (mode === '日薪制') return '出勤天数'
  return '填1计薪'
}

/** 把任意输入归一成 null 或数字：空串、undefined、NaN 都算「无数据」 */
export function normDuty(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).trim())
  if (!Number.isFinite(n)) return null
  return n
}

/** 单人单月应发。duty 为空返回 null（不是 0） */
export function calcMonth(
  emp: Pick<Employee, 'mode' | 'base' | 'dayRate'>,
  dutyRaw: unknown,
  params: SalaryParams = DEFAULT_PARAMS
): number | null {
  const duty = normDuty(dutyRaw)
  if (duty === null) return null

  if (emp.mode === '日薪制') {
    return round0(emp.dayRate * duty)
  }
  if (emp.mode === '固定月薪') {
    // 只要登记了就给全额，不看数值大小
    return round0(emp.base)
  }
  // 月薪制
  const { dayStd, restStd } = params
  if (dayStd <= 0) return round0(emp.base)
  return round0(emp.base + (restStd - duty) * (emp.base / dayStd))
}

/** 单人全年合计，全空返回 null */
export function calcYear(emp: Employee, params: SalaryParams = DEFAULT_PARAMS): number | null {
  let sum = 0
  let hit = false
  for (let i = 0; i < 12; i += 1) {
    const v = calcMonth(emp, emp.months[i], params)
    if (v !== null) {
      sum += v
      hit = true
    }
  }
  return hit ? sum : null
}

/** 单人某月应发，直接从员工身上取 */
export function monthOf(emp: Employee, index: number, params: SalaryParams = DEFAULT_PARAMS): number | null {
  return calcMonth(emp, emp.months[index], params)
}

/** 全员某月合计，全部空返回 null */
export function monthTotal(emps: Employee[], index: number, params: SalaryParams = DEFAULT_PARAMS): number | null {
  let sum = 0
  let hit = false
  for (const e of emps) {
    const v = monthOf(e, index, params)
    if (v !== null) {
      sum += v
      hit = true
    }
  }
  return hit ? sum : null
}

/** 全员全年合计 */
export function yearTotal(emps: Employee[], params: SalaryParams = DEFAULT_PARAMS): number | null {
  let sum = 0
  let hit = false
  for (const e of emps) {
    const v = calcYear(e, params)
    if (v !== null) {
      sum += v
      hit = true
    }
  }
  return hit ? sum : null
}

/** 把算式拼成一行的解释，鼠标悬停时看 */
export function explain(emp: Employee, index: number, params: SalaryParams = DEFAULT_PARAMS): string {
  const duty = normDuty(emp.months[index])
  if (duty === null) return `${MONTH_LABELS[index]}没有登记，不计入合计`
  if (emp.mode === '日薪制') {
    return `${emp.dayRate} 元/天 × ${duty} 天 = ${calcMonth(emp, duty, params)}`
  }
  if (emp.mode === '固定月薪') {
    return `固定月薪，登记了就发 ${emp.base} 元`
  }
  const diff = params.restStd - duty
  const sign = diff >= 0 ? '补' : '扣'
  return `${emp.base} ＋ (${params.restStd} − ${duty}) × ${emp.base}÷${params.dayStd} → ${sign} ${Math.abs(round0(diff * (emp.base / params.dayStd)))} 元 = ${calcMonth(emp, duty, params)}`
}