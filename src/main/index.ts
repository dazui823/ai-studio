import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { registerDbIpc } from './services/db.service'
import { registerChatIpc } from './services/chat.service'
import { registerPlanIpc } from './services/plan.service'
import { registerConfigIpc } from './services/config.service'
import { registerImageIpc } from './services/image.service'
import { registerKnowledgeIpc } from './services/knowledge.service'
import { registerMediaSchemePrivileges, registerRecordIpc } from './services/record.service'
import { registerSubtitleIpc } from './services/subtitle.service'
import { registerCoverIpc } from './services/cover.service'
import { registerExportIpc } from './services/export.service'
import { registerUpdaterIpc } from './services/updater.service'
import { registerAssetIpc } from './services/asset.service'
import { attachProcessHandlers, registerLoggerIpc } from './services/logger.service'
import {
  attachChildProcessLogging,
  attachRendererRecovery,
  markCleanExit,
  markRunning,
  notifyLastCrash
} from './services/crash.service'

const createWindow = () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    title: 'AI 创作智能体',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // 渲染进程崩了自动救回来；上次异常退出则提示一句
  attachRendererRecovery(win)
  notifyLastCrash(win)
}

// media:// 必须在 app ready 之前注册为特权协议
registerMediaSchemePrivileges()

app.whenReady().then(() => {
  void markRunning()
  attachProcessHandlers()
  attachChildProcessLogging()
  registerLoggerIpc()
  registerDbIpc()
  registerChatIpc()
  registerPlanIpc()
  registerConfigIpc()
  registerImageIpc()
  registerKnowledgeIpc()
  registerRecordIpc()
  registerSubtitleIpc()
  registerCoverIpc()
  registerExportIpc()
  registerUpdaterIpc()
  registerAssetIpc()
  ipcMain.handle('app:version', () => app.getVersion())
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  markCleanExit()
})
