import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'
import { resolveDbDir } from './services/paths'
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
import { registerLedgerIpc } from './services/ledger.service'
import { registerLedgerImportIpc } from './services/ledger-import.service'
import { registerLedgerWritebackIpc } from './services/ledger-writeback.service'
import { registerExpenseWritebackIpc } from './services/expense-writeback.service'
import { registerUiPrefsIpc } from './services/ui-prefs.service'
import { registerSalaryIpc } from './services/salary.service'
import { registerQuoteIpc } from './services/quote.service'
import { registerComboIpc } from './services/combo.service'
import { registerDishIpc } from './services/dish.service'
import { registerStockIpc } from './services/stock.service'
import { registerBillIpc } from './services/bill-recognize.service'
import { registerBillCommitIpc } from './services/bill-commit.service'
import { registerBillNameIpc } from './services/bill-name.service'
import { registerBillSupplierIpc } from './services/bill-supplier.service'
import { registerMobileIpc, startGateway } from './services/mobile-gateway.service'
import { registerSalesIpc } from './services/sales.service'
import { registerWorkbookIpc } from './services/workbook-export.service'
import { registerWorkbookImportIpc } from './services/workbook-import.service'
import { attachProcessHandlers, registerLoggerIpc } from './services/logger.service'
import {
  attachChildProcessLogging,
  attachRendererRecovery,
  markCleanExit,
  markRunning,
  notifyLastCrash
} from './services/crash.service'

/** Electron 默认挂一整套英文菜单，换成能用的中文 */
const buildAppMenu = () => {
  const dev = !app.isPackaged
  const sub: MenuItemConstructorOptions[] = [
    { label: '撤销', role: 'undo' },
    { label: '重做', role: 'redo' },
    { type: 'separator' },
    { label: '剪切', role: 'cut' },
    { label: '复制', role: 'copy' },
    { label: '粘贴', role: 'paste' },
    { label: '全选', role: 'selectAll' }
  ]
  const view: MenuItemConstructorOptions[] = [
    { label: '重新加载', role: 'reload' }
  ]
  if (dev) view.push({ label: '开发者工具', role: 'toggleDevTools' })
  view.push(
    { type: 'separator' },
    { label: '实际大小', role: 'resetZoom' },
    { label: '放大', role: 'zoomIn' },
    { label: '缩小', role: 'zoomOut' },
    { type: 'separator' },
    { label: '全屏', role: 'togglefullscreen' }
  )
  const template: MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        {
          label: '打开数据目录',
          click: () => {
            void shell.openPath(resolveDbDir())
          }
        },
        { type: 'separator' },
        { label: '退出', role: 'quit' }
      ]
    },
    { label: '编辑', submenu: sub },
    { label: '视图', submenu: view },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        { label: '关闭', role: 'close' }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

const createWindow = () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    title: '承煜亿嘉酒店智能体工作台',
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
  buildAppMenu()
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
  registerLedgerIpc()
  registerLedgerImportIpc()
  registerLedgerWritebackIpc()
  registerExpenseWritebackIpc()
  registerUiPrefsIpc()
  registerSalaryIpc()
  registerQuoteIpc()
  registerComboIpc()
  registerDishIpc()
  registerStockIpc()
  registerBillIpc()
  registerBillCommitIpc()
  registerBillNameIpc()
  registerBillSupplierIpc()
  registerMobileIpc()
  // 手机拍照入库的服务：起不来也不影响主界面，错误记在 mobile-gateway.json 里
  void startGateway({
    onShot: (path) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (!win) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      win.webContents.send('mobile:shot', path)
    }
  })
  registerSalesIpc()
  registerWorkbookIpc()
  registerWorkbookImportIpc()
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
