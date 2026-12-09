import { app, ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

export interface ProjectRecord {
  id: string
  name: string
  description: string
  createdAt: number
  updatedAt: number
}

/**
 * 测试数据固定 id，写死在代码里。
 * 数据安全规矩（与 README 一致）：
 * 1. 任何清理/批量删除，动手前先把 db 目录整体复制成 db-backup-时间戳（db 同级）。
 * 2. 删除只允许按明确的 id 列表走；禁止按项目名字前缀匹配，禁止按条件扫描全表。
 * 3. 测试数据统一用 TEST- 前缀的固定 id。
 */
export const TEST_PROJECT_IDS: string[] = ['TEST-DEMO-001']

function resolveDbDir(): string {
  // 开发期落在工程根 db/；打包后的数据目录由 P9 统一切到 %APPDATA%\ai-studio
  return app.isPackaged ? join(app.getPath('userData'), 'db') : join(process.cwd(), 'db')
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function formatTimestamp(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(
    d.getHours()
  )}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

async function ensureDbDir(): Promise<string> {
  const dbDir = resolveDbDir()
  await fs.mkdir(dbDir, { recursive: true })
  return dbDir
}

/** 把 db 目录整体复制到同级 db-backup-时间戳，返回备份目录路径。 */
export async function backupDb(): Promise<string> {
  const dbDir = await ensureDbDir()
  const backupDir = join(join(dbDir, '..'), `db-backup-${formatTimestamp(new Date())}`)
  await fs.cp(dbDir, backupDir, { recursive: true })
  return backupDir
}

export async function readProjects(): Promise<ProjectRecord[]> {
  const dbDir = await ensureDbDir()
  const file = join(dbDir, 'projects.json')
  if (!existsSync(file)) return []
  const raw = await fs.readFile(file, 'utf-8')
  return JSON.parse(raw) as ProjectRecord[]
}

async function writeProjects(projects: ProjectRecord[]): Promise<void> {
  const dbDir = await ensureDbDir()
  await fs.writeFile(
    join(dbDir, 'projects.json'),
    JSON.stringify(projects, null, 2),
    'utf-8'
  )
}

export async function createProject(project: ProjectRecord): Promise<ProjectRecord> {
  const projects = await readProjects()
  projects.push(project)
  await writeProjects(projects)
  return project
}

/**
 * 只按明确 id 列表删除：
 * - 动手前先备份；
 * - 仅用 id 集合过滤，不按名字前缀匹配，不做全表条件扫描。
 */
export async function deleteProjectsByIds(ids: string[]): Promise<ProjectRecord[]> {
  if (ids.length === 0) return readProjects()
  await backupDb()
  const projects = await readProjects()
  const idSet = new Set(ids)
  const remaining = projects.filter((p) => !idSet.has(p.id))
  await writeProjects(remaining)
  return remaining
}

export function registerDbIpc(): void {
  ipcMain.handle('db:list', () => readProjects())
  ipcMain.handle('db:create', (_e, project: ProjectRecord) => createProject(project))
  ipcMain.handle('db:delete', (_e, ids: string[]) => deleteProjectsByIds(ids))
  ipcMain.handle('db:backup', () => backupDb())
}
