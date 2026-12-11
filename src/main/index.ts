import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { registerDbIpc } from './services/db.service'
import { registerChatIpc } from './services/chat.service'
import { registerPlanIpc } from './services/plan.service'
import { registerConfigIpc } from './services/config.service'
import { registerImageIpc } from './services/image.service'
import { registerKnowledgeIpc } from './services/knowledge.service'
import { registerUpdaterIpc } from './services/updater.service'
import { attachProcessHandlers, registerLoggerIpc } from './services/logger.service'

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
}

app.whenReady().then(() => {
  attachProcessHandlers()
  registerLoggerIpc()
  registerDbIpc()
  registerChatIpc()
  registerPlanIpc()
  registerConfigIpc()
  registerImageIpc()
  registerKnowledgeIpc()
  registerUpdaterIpc()
  ipcMain.handle('app:version', () => app.getVersion())
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
