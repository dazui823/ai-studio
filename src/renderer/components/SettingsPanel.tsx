import { useEffect, useState } from 'react'
import { useConfigStore } from '../store/config.store'

export default function SettingsPanel() {
  const { config, load, setKey: saveKey } = useConfigStore()
  const [key, setKey] = useState('')

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (config) setKey(config.apiKey)
  }, [config])

  const save = async () => {
    await saveKey(key.trim())
  }

  return (
    <div className="panel">
      <h2>模型设置</h2>
      <div className="plan-row">接口地址：{config?.baseUrl}</div>
      <div className="plan-row">模型：{config?.model}</div>
      <input
        className="input"
        type="password"
        placeholder="出图密钥（Bearer Token）"
        value={key}
        onChange={(e) => setKey(e.target.value)}
      />
      <button className="btn" onClick={save}>
        保存密钥
      </button>
      {!config?.apiKey && (
        <div className="empty">
          未配置密钥：封面图走假服务器模拟；保存密钥后走真实接口。
        </div>
      )}
    </div>
  )
}
