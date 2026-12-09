import { useEffect } from 'react'
import { useImageStore } from '../store/image.store'
import { useConfigStore } from '../store/config.store'

interface CoverImageProps {
  planId: string
  projectId: string
  prompt: string
}

export default function CoverImage({ planId, projectId, prompt }: CoverImageProps) {
  const { records, generating, seconds, error, dataUrlByRecord, loadByPlan, generate, cancel } =
    useImageStore()
  const { config } = useConfigStore()
  const hasKey = !!config?.apiKey.trim()

  useEffect(() => {
    void loadByPlan(planId)
  }, [planId, loadByPlan])

  const list = records.filter((r) => r.planId === planId)

  return (
    <div className="cover-block">
      <div className="plan-row">封面图</div>
      {list.map((r) => (
        <img key={r.id} className="cover-img" src={dataUrlByRecord[r.id]} alt="封面图" />
      ))}
      {generating && <div className="plan-row">生成中…（已 {seconds}s）</div>}
      {error && <div className="error">{error}</div>}
      <div className="cover-actions">
        {hasKey ? (
          <button
            className="btn"
            disabled={generating}
            onClick={() => generate({ planId, projectId, prompt })}
          >
            生成封面图
          </button>
        ) : (
          <button className="btn" disabled title="未配置出图密钥，真实接口不可用">
            生成封面图（未配置密钥）
          </button>
        )}
        {!hasKey && (
          <button
            className="btn btn-ghost"
            disabled={generating}
            onClick={() => generate({ planId, projectId, prompt })}
          >
            假服务器模拟
          </button>
        )}
        {generating && (
          <button className="btn btn-danger" onClick={cancel}>
            取消
          </button>
        )}
      </div>
    </div>
  )
}
