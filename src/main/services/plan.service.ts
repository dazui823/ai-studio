import { app, ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

export interface PlanRecord {
  id: string
  projectId: string
  title: string
  audience: string
  hook: string
  structure: string[]
  references: string[]
  cta: string
  sourceText: string
  createdAt: number
}

/** 素材超长截断阈值：10k 字符。 */
export const MAX_SOURCE_CHARS = 10000

function resolveDbDir(): string {
  return app.isPackaged ? join(app.getPath('userData'), 'db') : join(process.cwd(), 'db')
}

async function ensureDbDir(): Promise<string> {
  const dbDir = resolveDbDir()
  await fs.mkdir(dbDir, { recursive: true })
  return dbDir
}

/** 素材解析：去首尾空白，超长按 10k 截断。 */
export function truncateSource(text: string): string {
  const cleaned = text.replace(/\r/g, '').trim()
  if (cleaned.length <= MAX_SOURCE_CHARS) return cleaned
  return cleaned.slice(0, MAX_SOURCE_CHARS)
}

let planCounter = 0
const nextPlanId = () => `plan-${Date.now()}-${planCounter++}`

/**
 * 结构化生成方案。
 * 当前为模板结构化（保证字段齐全、可落盘）；真实上游模型接入点留在这里，通道与落盘不变。
 */
function buildPlan(projectId: string, source: string): PlanRecord {
  const lines = source
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)

  const title = lines[0]?.slice(0, 30) || '未命名方案'
  const hook = lines[0] ? `开头钩子：${lines[0].slice(0, 40)}` : '开头钩子待补充'
  const structure =
    lines.slice(0, 3).map((l, i) => `第${i + 1}段：${l.slice(0, 50)}`)
  const references = lines.slice(0, 3)

  return {
    id: nextPlanId(),
    projectId,
    title,
    audience: '结合素材描述的目标人群（待真实模型细化）',
    hook,
    structure: structure.length > 0 ? structure : ['结构待补充'],
    references,
    cta: '结尾行动：引导点赞 / 关注 / 咨询（待真实模型细化）',
    sourceText: source,
    createdAt: Date.now()
  }
}

export async function readPlans(): Promise<PlanRecord[]> {
  const dbDir = await ensureDbDir()
  const file = join(dbDir, 'plans.json')
  if (!existsSync(file)) return []
  const raw = await fs.readFile(file, 'utf-8')
  return JSON.parse(raw) as PlanRecord[]
}

async function writePlans(plans: PlanRecord[]): Promise<void> {
  const dbDir = await ensureDbDir()
  await fs.writeFile(
    join(dbDir, 'plans.json'),
    JSON.stringify(plans, null, 2),
    'utf-8'
  )
}

export async function listPlansByProject(projectId: string): Promise<PlanRecord[]> {
  const plans = await readPlans()
  return plans.filter((p) => p.projectId === projectId)
}

export async function createPlan(
  projectId: string,
  sourceText: string
): Promise<PlanRecord> {
  const source = truncateSource(sourceText)
  if (!source) {
    throw new Error('素材不能为空，请先粘贴素材再生成方案')
  }
  const plan = buildPlan(projectId, source)
  const plans = await readPlans()
  plans.push(plan)
  await writePlans(plans)
  return plan
}

export function registerPlanIpc(): void {
  ipcMain.handle('plan:list', (_e, projectId: string) => listPlansByProject(projectId))
  ipcMain.handle('plan:create', (_e, projectId: string, sourceText: string) =>
    createPlan(projectId, sourceText)
  )
}
