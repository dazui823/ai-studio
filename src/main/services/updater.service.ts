import { BrowserWindow, ipcMain } from 'electron'
import { autoUpdater } from 'electron-updater'
import { logInfo, reportError } from './logger.service'

export type UpdateEvent =
  | { type: 'checking' }
  | { type: 'available'; version: string }
  | { type: 'not-available' }
  | { type: 'download-progress'; percent: number; transferred: number; total: number }
  | { type: 'downloaded'; version: string }
  | { type: 'error'; message: string }

function send(payload: UpdateEvent): void {
  const win = BrowserWindow.getAllWindows()[0]
  win?.webContents.send('updater:event', payload)
}

function bindUpdater(): void {
  // 不自动下载，由用户在设置页手动触发；退出时再安装已下载好的包。
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => {
    void logInfo('updater', '检查更新中')
    send({ type: 'checking' })
  })

  autoUpdater.on('update-available', (info) => {
    const version = info?.version ?? ''
    void logInfo('updater', `发现新版本 ${version}`)
    send({ type: 'available', version })
  })

  autoUpdater.on('update-not-available', () => {
    void logInfo('updater', '当前已是最新版本')
    send({ type: 'not-available' })
  })

  autoUpdater.on('download-progress', (info) => {
    send({
      type: 'download-progress',
      percent: info.percent ?? 0,
      transferred: info.transferred ?? 0,
      total: info.total ?? 0
    })
  })

  autoUpdater.on('update-downloaded', (info) => {
    const version = info?.version ?? ''
    void logInfo('updater', `更新包已下载 ${version}`)
    send({ type: 'downloaded', version })
  })

  autoUpdater.on('error', (err) => {
    const message = err instanceof Error ? err.message : String(err)
    void reportError('updater', err)
    send({ type: 'error', message })
  })
}

export function registerUpdaterIpc(): void {
  bindUpdater()

  ipcMain.handle('updater:check', async () => {
    try {
      const res = await autoUpdater.checkForUpdates()
      return { status: 'checked', version: res?.updateInfo?.version ?? '' }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      void reportError('updater', err)
      return { status: 'error', message }
    }
  })

  ipcMain.handle('updater:download', async () => {
    try {
      await autoUpdater.downloadUpdate()
      return { status: 'downloaded' }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      void reportError('updater', err)
      return { status: 'error', message }
    }
  })

  ipcMain.handle('updater:install', () => {
    autoUpdater.quitAndInstall()
  })
}
