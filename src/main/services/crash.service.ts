import { app, BrowserWindow, dialog } from 'electron'
import { promises as fs, rmSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDbDir } from './paths'
import { writeJsonAtomic } from './fs-safe'
import { logInfo, reportError } from './logger.service'

/**
 * 崩溃恢复：
 * 1. 启动时落一个运行标记，正常退出才删；下次启动看到标记还在，说明上次是异常退出。
 * 2. 渲染进程崩了自动重载，60 秒内最多 3 次，防止死循环。
 */

const FLAG = '.running'

/** 只有打包版默认启用，开发期 electron-vite 频繁重启会误报；可用环境变量强制打开。 */
function enabled(): boolean {
  return app.isPackaged || process.env.AI_STUDIO_CRASH_DETECT === '1'
}

function flagFile(): string {
  return join(resolveDbDir(), FLAG)
}

/** 启动时写标记。 */
export async function markRunning(): Promise<void> {
  if (!enabled()) return
  try {
    await fs.mkdir(resolveDbDir(), { recursive: true })
    await writeJsonAtomic(flagFile(), { pid: process.pid, at: Date.now() })
  } catch {
    // 标记失败不影响启动
  }
}

/** 正常退出时删标记。before-quit 是同步时机，这里必须同步删。 */
export function markCleanExit(): void {
  if (!enabled()) return
  try {
    rmSync(flagFile(), { force: true })
  } catch {
    // 删不掉就算了，最多下次误报一次
  }
}

/** 取走上一次的崩溃时间（读完即清）；没有异常退出返回 0。 */
export async function takeLastCrash(): Promise<number> {
  if (!enabled()) return 0
  const file = flagFile()
  if (!existsSync(file)) return 0
  let at = 0
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf-8')) as { at?: number }
    at = Number(raw?.at) || 0
  } catch {
    at = 0
  }
  await fs.rm(file, { force: true }).catch(() => undefined)
  return at
}

/** 渲染进程崩溃自动重载。 */
export function attachRendererRecovery(win: BrowserWindow): void {
  let recent: number[] = []

  win.webContents.on('render-process-gone', (_e, details) => {
    void reportError(
      'renderer-gone',
      new Error(`reason=${details.reason} exitCode=${details.exitCode}`)
    )

    const now = Date.now()
    recent = recent.filter((t) => now - t < 60_000)
    if (recent.length >= 3) {
      void logInfo('crash', '渲染进程 60 秒内崩了 3 次，停止自动重载')
      return
    }
    recent.push(now)
    void logInfo('crash', '渲染进程崩溃，600ms 后自动重载')

    setTimeout(() => {
      if (win.isDestroyed()) return
      win.reload()
    }, 600)
  })
}

/** 上一轮异常退出的提示。窗口加载完再弹，不挡启动。 */
export function notifyLastCrash(win: BrowserWindow): void {
  win.webContents.once('did-finish-load', () => {
    void (async () => {
      const at = await takeLastCrash()
      if (!at) return
      const when = new Date(at).toLocaleString('zh-CN')
      void dialog.showMessageBox(win, {
        type: 'warning',
        title: '上次没有正常退出',
        message: `检测到上次运行在 ${when} 意外结束。`,
        detail: '这次已经正常启动，项目、素材和知识库都在。如果反复出现，把日志目录里的文件发给我。',
        buttons: ['知道了'],
        noLink: true
      })
    })()
  })
}

/** 子进程（GPU、网络、工具进程）意外退出，只记录，不处理。 */
export function attachChildProcessLogging(): void {
  app.on('child-process-gone', (_e, details) => {
    void logInfo(
      'crash',
      `child-process-gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`
    )
  })
}