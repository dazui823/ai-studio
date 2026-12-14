import { ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDbDir } from './paths'
import {
  DEFAULT_PARAMS,
  SALARY_MODES,
  type Employee,
  type SalaryMode,
  type SalaryParams
} from './salary.calc'

/**
 * 薪酬台账（3.1-M6）
 *
 * 存三样：计薪参数、员工档案、每人 12 个月的登记天数。
 * 文件：<db>/salary.json，和 ui.json 同一个目录。
 * 第一次读不到就落一份种子档案（工资表-2026年度 的 9 个人），之后以文件为准。
 * 每次写之前把旧文件复制成 salary.json.bak，坏了能捞回来。
 */

export interface SalaryData {
  params: SalaryParams
  employees: Employee[]
  updatedAt: number
}

export interface EmployeeInput {
  id?: string
  name: string
  dept?: string
  post?: string
  /** 不传＝不改（新建时默认月薪制） */
  mode?: SalaryMode
  base?: number
  dayRate?: number
  status?: '在职' | '已离职'
  note?: string
  months?: (number | null)[]
}

/** 12 个 null 打底，保证长度恒为 12 */
function blankMonths(): (number | null)[] {
  return new Array<number | null>(12).fill(null)
}

function padMonths(src?: (number | null)[]): (number | null)[] {
  const out = blankMonths()
  if (!src) return out
  for (let i = 0; i < 12 && i < src.length; i += 1) {
    const v = src[i]
    out[i] = typeof v === 'number' && Number.isFinite(v) ? v : null
  }
  return out
}

/** 种子：工资表-2026年度 的 9 个人，11 月之前的天数照原表填 */
function seedEmployees(): Employee[] {
  const N = null
  return [
    {
      id: 'emp-lianghuitang',
      name: '梁会堂',
      dept: '后厨',
      post: '大厨',
      mode: '月薪制',
      base: 8000,
      dayRate: 0,
      status: '在职',
      months: [2.5, 3, 1, 2.5, 2.5, 2, 0.5, 2.5, 1, 2, 1, N]
    },
    {
      id: 'emp-liushuai',
      name: '刘帅',
      dept: '后厨',
      post: '凉菜 / 副灶',
      mode: '月薪制',
      base: 7000,
      dayRate: 0,
      status: '在职',
      months: [1, 1.5, 0.5, 1, 3, 0, 0.5, 2.5, 1.5, 1, 2.5, N]
    },
    {
      id: 'emp-nanyanchao',
      name: '南延超',
      dept: '后厨',
      post: '配菜',
      mode: '月薪制',
      base: 5000,
      dayRate: 0,
      status: '在职',
      note: '1、2 月不在职',
      months: [N, N, 12, 2, 5, 2, 2, 2, 2, 1.5, 2, N]
    },
    {
      id: 'emp-qixin',
      name: '齐欣',
      dept: '管理',
      post: '老板 / 财务主管',
      mode: '月薪制',
      base: 5000,
      dayRate: 0,
      status: '在职',
      note: '股东，按老板成本口径计价',
      months: [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, N]
    },
    {
      id: 'emp-huangxutao',
      name: '黄旭涛',
      dept: '后厨',
      post: '厨师长',
      mode: '月薪制',
      base: 5000,
      dayRate: 0,
      status: '在职',
      note: '股东，按老板成本口径计价',
      months: [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, N]
    },
    {
      id: 'emp-wangmengzhe',
      name: '王孟哲',
      dept: '前厅',
      post: '服务员',
      mode: '日薪制',
      base: 0,
      dayRate: 100,
      status: '在职',
      months: [N, N, N, N, N, N, N, N, N, N, 26.5, N]
    },
    {
      id: 'emp-chenglina',
      name: '程丽娜',
      dept: '前厅',
      post: '大堂经理（兼接待、收银）',
      mode: '日薪制',
      base: 0,
      dayRate: 150,
      status: '在职',
      note: '12-02 预支 4,500 待冲抵',
      months: [N, N, N, N, N, N, N, N, N, N, 26, N]
    },
    {
      id: 'emp-mayihao',
      name: '马一昊',
      dept: '前厅',
      post: '服务员',
      mode: '日薪制',
      base: 0,
      dayRate: 60,
      status: '已离职',
      note: '12 月起不再计入',
      months: [N, N, N, N, N, N, N, N, N, N, 17.5, N]
    },
    {
      id: 'emp-chengyuxia',
      name: '程玉霞',
      dept: '后厨',
      post: '洗碗工',
      mode: '固定月薪',
      base: 2500,
      dayRate: 0,
      status: '在职',
      note: '固定 2,500，不按公休扣补',
      months: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, N]
    }
  ]
}

function seedData(): SalaryData {
  return { params: { ...DEFAULT_PARAMS }, employees: seedEmployees(), updatedAt: 0 }
}

async function dataPath(): Promise<string> {
  const dir = resolveDbDir()
  await fs.mkdir(dir, { recursive: true })
  return join(dir, 'salary.json')
}

/** 字段兜底，防止手改文件写坏把整页拖崩 */
function normalize(d: Partial<SalaryData> | null | undefined): SalaryData {
  const params = d?.params
  const dayStd = Number(params?.dayStd)
  const restStd = Number(params?.restStd)
  const emps: Employee[] = []
  for (const raw of Array.isArray(d?.employees) ? d.employees : []) {
    if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) continue
    const mode = SALARY_MODES.includes(raw.mode as SalaryMode) ? (raw.mode as SalaryMode) : '月薪制'
    const base = Number(raw.base)
    const dayRate = Number(raw.dayRate)
    emps.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : `emp-${emps.length + 1}-${raw.name}`,
      name: raw.name.trim(),
      dept: typeof raw.dept === 'string' ? raw.dept : '',
      post: typeof raw.post === 'string' ? raw.post : '',
      mode,
      base: Number.isFinite(base) ? base : 0,
      dayRate: Number.isFinite(dayRate) ? dayRate : 0,
      status: raw.status === '已离职' ? '已离职' : '在职',
      note: typeof raw.note === 'string' ? raw.note : '',
      months: padMonths(raw.months)
    })
  }
  return {
    params: {
      dayStd: Number.isFinite(dayStd) && dayStd > 0 ? dayStd : DEFAULT_PARAMS.dayStd,
      restStd: Number.isFinite(restStd) && restStd >= 0 ? restStd : DEFAULT_PARAMS.restStd
    },
    employees: emps,
    updatedAt: Number(d?.updatedAt) || 0
  }
}

export async function readSalary(): Promise<SalaryData> {
  const file = await dataPath()
  if (!existsSync(file)) {
    const fresh = seedData()
    await fs.writeFile(file, JSON.stringify(fresh, null, 2), 'utf-8')
    return fresh
  }
  try {
    const raw = await fs.readFile(file, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<SalaryData>
    const data = normalize(parsed)
    // 文件是空的（从没存过人）也补种子，不然页面一片空白
    if (data.employees.length === 0) {
      const fresh = seedData()
      await fs.writeFile(file, JSON.stringify(fresh, null, 2), 'utf-8')
      return fresh
    }
    return data
  } catch {
    // 解析不了就当没有，别让整页崩在这里
    return seedData()
  }
}

/** 写之前先留一份 .bak */
async function backup(file: string): Promise<void> {
  if (!existsSync(file)) return
  try {
    await fs.copyFile(file, `${file}.bak`)
  } catch {
    // 备份失败不阻断写入
  }
}

/**
 * 写操作串行队列。
 * 每个写都是「读文件 → 改 → 写回」，两格连着改会读到同一份旧快照，
 * 后写的那次把前一次抹掉。这里排成一条队，一次只跑一个。
 */
let writeChain: Promise<unknown> = Promise.resolve()

function queued<T>(task: () => Promise<T>): Promise<T> {
  const run = writeChain.then(task, task)
  writeChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

export async function writeSalary(data: SalaryData): Promise<SalaryData> {
  const file = await dataPath()
  const next: SalaryData = { ...data, updatedAt: Date.now() }
  await backup(file)
  await fs.writeFile(file, JSON.stringify(next, null, 2), 'utf-8')
  return next
}

export function saveEmployee(input: EmployeeInput): Promise<SalaryData> {
  return queued(() => saveEmployeeInner(input))
}

async function saveEmployeeInner(input: EmployeeInput): Promise<SalaryData> {
  const data = await readSalary()
  const list = data.employees.slice()
  const idx = input.id ? list.findIndex((e) => e.id === input.id) : -1

  const name = (input.name || '').trim()
  const pickMode = (fallback: SalaryMode): SalaryMode =>
    input.mode && SALARY_MODES.includes(input.mode) ? input.mode : fallback

  if (idx >= 0) {
    const old = list[idx]
    list[idx] = {
      ...old,
      name: name || old.name,
      dept: input.dept !== undefined ? input.dept : old.dept,
      post: input.post !== undefined ? input.post : old.post,
      mode: pickMode(old.mode),
      base: input.base !== undefined && Number.isFinite(input.base) ? input.base : old.base,
      dayRate: input.dayRate !== undefined && Number.isFinite(input.dayRate) ? input.dayRate : old.dayRate,
      status: input.status === '已离职' ? '已离职' : input.status === '在职' ? '在职' : old.status,
      note: input.note !== undefined ? input.note : old.note,
      months: input.months ? padMonths(input.months) : old.months
    }
  } else {
    if (!name) throw new Error('姓名不能为空')
    list.push({
      id: `emp-${Date.now().toString(36)}`,
      name,
      dept: input.dept ?? '',
      post: input.post ?? '',
      mode: pickMode('月薪制'),
      base: Number.isFinite(input.base) ? (input.base as number) : 0,
      dayRate: Number.isFinite(input.dayRate) ? (input.dayRate as number) : 0,
      status: input.status === '已离职' ? '已离职' : '在职',
      note: input.note ?? '',
      months: padMonths(input.months)
    })
  }

  return writeSalary({ ...data, employees: list })
}

export function deleteEmployee(id: string): Promise<SalaryData> {
  return queued(async () => {
    const data = await readSalary()
    return writeSalary({ ...data, employees: data.employees.filter((e) => e.id !== id) })
  })
}

/** 改某人某月的天数，null 表示清空 */
export function setDuty(id: string, monthIndex: number, duty: number | null): Promise<SalaryData> {
  return queued(async () => {
    if (monthIndex < 0 || monthIndex > 11) throw new Error('月份超出范围')
    const data = await readSalary()
    const list = data.employees.map((e) => {
      if (e.id !== id) return e
      const months = e.months.slice()
      months[monthIndex] = typeof duty === 'number' && Number.isFinite(duty) ? duty : null
      return { ...e, months }
    })
    return writeSalary({ ...data, employees: list })
  })
}

export function saveParams(patch: Partial<SalaryParams>): Promise<SalaryData> {
  return queued(async () => {
    const data = await readSalary()
    const dayStd = Number(patch.dayStd)
    const restStd = Number(patch.restStd)
    return writeSalary({
      ...data,
      params: {
        dayStd: Number.isFinite(dayStd) && dayStd > 0 ? dayStd : data.params.dayStd,
        restStd: Number.isFinite(restStd) && restStd >= 0 ? restStd : data.params.restStd
      }
    })
  })
}

/** 恢复到种子档案（覆盖前留 .bak） */
export function resetSalary(): Promise<SalaryData> {
  return queued(async () => writeSalary(seedData()))
}

export function registerSalaryIpc(): void {
  ipcMain.handle('salary:get', async () => readSalary())
  ipcMain.handle('salary:saveEmployee', async (_e, input: EmployeeInput) => saveEmployee(input))
  ipcMain.handle('salary:deleteEmployee', async (_e, id: string) => deleteEmployee(id))
  ipcMain.handle('salary:setDuty', async (_e, id: string, monthIndex: number, duty: number | null) =>
    setDuty(id, monthIndex, duty)
  )
  ipcMain.handle('salary:saveParams', async (_e, patch: Partial<SalaryParams>) => saveParams(patch))
  ipcMain.handle('salary:reset', async () => resetSalary())
}