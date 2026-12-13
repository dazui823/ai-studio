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

/** 把内部错误码剥掉，只给用户看人话。 */
function cleanError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  return raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '')
    .replace(/^CONFIG_[A-Z]+:/, '')
}

/** 从全量模型里筛出各用途的候选。datalist 只是建议，写错了仍能保存。 */
function pickCandidates(models: string[], kind: 'chat' | 'vision' | 'image'): string[] {
  if (kind === 'vision') {
    return models.filter((m) => /vl|vision/i.test(m))
  }
  if (kind === 'image') {
    return models.filter((m) => /kolors|flux|dall-?e|stable-?diffusion|seedream|sd3|imagen/i.test(m))
  }
  return models.filter(
    (m) => !/embedding|reranker/i.test(m) && !/vl|vision/i.test(m) && !/kolors|flux|dall-?e|stable-?diffusion|seedream/i.test(m)
  )
}

export default function SettingsPanel() {
  const {
    config,
    load,
    setKey: saveKey,
    saveChatModel,
    saveVisionModel,
    saveImageModel
  } = useConfigStore()
  const [key, setKey] = useState('')
  const [chatModel, setChatModel] = useState('')
  const [visionModel, setVisionModel] = useState('')
  const [imageModel, setImageModel] = useState('')
  const [version, setVersion] = useState('')
  const [updater, setUpdater] = useState<UpdaterState>({ status: 'idle' })

  const [models, setModels] = useState<string[]>([])
  const [modelsBusy, setModelsBusy] = useState(false)
  const [modelsMsg, setModelsMsg] = useState('')
  const [modelsErr, setModelsErr] = useState('')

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

  const saveImageModelHandler = async () => {
    const value = imageModel.trim()
    if (!value) return
    await saveImageModel(value)
    setImageModel('')
  }

  const fetchModels = async () => {
    setModelsBusy(true)
    setModelsMsg('')
    setModelsErr('')
    try {
      const list = await window.configApi.models()
      setModels(list)
      setModelsMsg(`拉到 ${list.length} 个可用模型，输入框里可以直接选`)
    } catch (e) {
      setModelsErr(cleanError(e))
    } finally {
      setModelsBusy(false)
    }
  }

  const chatList = pickCandidates(models, 'chat')
  const visionList = pickCandidates(models, 'vision')
  const imageList = pickCandidates(models, 'image')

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

        <button className="btn btn-ghost" type="button" onClick={() => void fetchModels()} disabled={modelsBusy}>
          {modelsBusy ? '正在拉取…' : '拉取可用模型列表'}
        </button>
        {modelsMsg && <div className="kb-msg">{modelsMsg}</div>}
        {modelsErr && <div className="kb-err">{modelsErr}</div>}

        <div className="plan-row">对话模型（纯文本对话用）：</div>
        <input
          className="input"
          placeholder="对话模型名，例如 Qwen/Qwen3-8B"
          list="dl-chat-model"
          value={chatModel}
          onChange={(e) => setChatModel(e.target.value)}
        />
        <datalist id="dl-chat-model">
          {chatList.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <button className="btn" onClick={saveModelHandler}>
          保存对话模型
        </button>

        <div className="plan-row">视觉模型（带图对话用，纯文本模型看不懂图）：</div>
        <input
          className="input"
          placeholder="视觉模型名，例如 Qwen/Qwen3-VL-8B-Instruct"
          list="dl-vision-model"
          value={visionModel || config?.visionModel || ''}
          onChange={(e) => setVisionModel(e.target.value)}
        />
        <datalist id="dl-vision-model">
          {visionList.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <button className="btn" onClick={saveVisionModelHandler}>
          保存视觉模型
        </button>

        <div className="plan-row">出图模型（生成封面图用）：</div>
        <input
          className="input"
          placeholder="出图模型名，例如 Kwai-Kolors/Kolors"
          list="dl-image-model"
          value={imageModel || config?.model || ''}
          onChange={(e) => setImageModel(e.target.value)}
        />
        <datalist id="dl-image-model">
          {imageList.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <button className="btn" onClick={saveImageModelHandler}>
          保存出图模型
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