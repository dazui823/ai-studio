import { useEffect, useState } from 'react'
import { useConfigStore } from '../store/config.store'

export default function SettingsPanel() {
  const { config, load, setKey: saveKey, saveChatModel } = useConfigStore()
  const [key, setKey] = useState('')
  const [chatModel, setChatModel] = useState('')

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (config) {
      setKey(config.apiKey)
      setChatModel(config.chatModel)
    }
  }, [config])

  const saveKeyHandler = async () => {
    await saveKey(key.trim())
  }

  const saveModelHandler = async () => {
    await saveChatModel(chatModel.trim())
  }

  return (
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
  )
}
