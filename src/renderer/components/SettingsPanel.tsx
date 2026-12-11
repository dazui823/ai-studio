import { useEffect, useState } from 'react'
import { useConfigStore } from '../store/config.store'
import type { UpdateEvent } from '../../main/services/updater.service'

type UpdaterState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'available'; version: string }
  | { status: 'not-available' }
  | { status: 'downloading'; percent: number }
  | { status: 'downloaded'; version: string }
  | { status: 'error'; message: string }

function applyEvent(state: UpdaterState, evt: UpdateEvent): UpdaterState {
  switch (evt.type) {
    case 'checking':
      return { status: 'checking' }
    case 'available':
      return { status: 'available', version: evt.version }
    case 'not-available':
      return { status: 'not-available' }
    case 'download-progress':
      return { status: 'downloading', percent: Math.round(evt.percent) }
    case 'downloaded':
      return { status: 'downloaded', version: evt.version }
    case 'error':
      return { status: 'error', message: evt.message }
    default:
      return state
  }
}

export default function SettingsPanel() {
  const { config, load, setKey: saveKey, saveChatModel, saveVisionModel } = useConfigStore()
  const [key, setKey] = useState('')
  const [chatModel, setChatModel] = useState('')
  const [visionModel, setVisionModel] = useState('')
  const [version, setVersion] = useState('')
  const [updater, setUpdater] = useState<UpdaterState>({ status: 'idle' })

  useEffect(() => {
    void load()
    void window.appApi.version().then(setVersion)
  }, [load])

  useEffect(() => {
    return window.updaterApi.onEvent((evt) => setUpdater((s) => applyEvent(s, evt)))
  }, [])

  const saveKeyHandler = async () => {
    await saveKey(key.trim())
  }

  const saveModelHandler = async () => {
    await saveChatModel(chatModel.trim())
  }

  const saveVisionModelHandler = async () => {
    const value = visionModel.trim()
    if (!value) return
    await saveVisionModel(value)
    setVisionModel('')
  }

  const handleCheck = async () => {
    await window.updaterApi.check()
  }

  const handleDownload = async () => {
    await window.updaterApi.download()
  }

  const handleInstall = () => {
    window.updaterApi.install()
  }

  return (
    <>
      <div className="panel">
        <h2>模型设置</h2>
        <div className="plan-row">接口地址：{config?.baseUrl}</div>
        <div className="plan-row">出图模型：{config?.model}</div>

        <div className="plan-row">对话模型：</div>
        <input
          className="input"
          placeholder="对话模型名"
          value={chatModel}
          onChange={(e) => setChatModel(e.target.value)}
        />
        <button className="btn" onClick={saveModelHandler}>
          保存对话模型
        </button>

        <div className="plan-row">视觉模型（带图对话用，纯文本模型看不懂图）：</div>
        <input
          className="input"
          placeholder="视觉模型名"
          value={visionModel || config?.visionModel || ''}
          onChange={(e) => setVisionModel(e.target.value)}
        />
        <button className="btn" onClick={saveVisionModelHandler}>
          保存视觉模型
        </button>

        <div className="plan-row">对话密钥（Bearer Token，与出图共用）：</div>
        <input
          className="input"
          type="password"
          placeholder="密钥"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <button className="btn" onClick={saveKeyHandler}>
          保存密钥
        </button>

        {!config?.apiKey && (
          <div className="empty">
            未配置密钥：对话走本地回声、封面图走假服务器模拟；保存密钥后走真实接口。
          </div>
        )}
      </div>

      <div className="panel">
        <h2>关于 / 更新</h2>
        <div className="plan-row">当前版本：{version || '未知'}</div>

        {updater.status === 'idle' && (
          <button className="btn" onClick={handleCheck}>
            检查更新
          </button>
        )}
        {updater.status === 'checking' && <div className="plan-row">正在检查更新…</div>}
        {updater.status === 'not-available' && (
          <div className="plan-row">当前已是最新版本。</div>
        )}
        {updater.status === 'available' && (
          <>
            <div className="plan-row">发现新版本：{updater.version}</div>
            <button className="btn" onClick={handleDownload}>
              下载更新
            </button>
          </>
        )}
        {updater.status === 'downloading' && (
          <div className="plan-row">正在下载：{updater.percent}%</div>
        )}
        {updater.status === 'downloaded' && (
          <>
            <div className="plan-row">更新包已下载{updater.version ? `（${updater.version}）` : ''}，重启后安装。</div>
            <button className="btn btn-danger" onClick={handleInstall}>
              立即重启并安装
            </button>
          </>
        )}
        {updater.status === 'error' && (
          <div className="error">更新失败：{updater.message}</div>
        )}
      </div>
    </>
  )
}
