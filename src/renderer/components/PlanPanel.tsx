import { useEffect, useState } from 'react'
import { usePlanStore } from '../store/plan.store'
import type { PlanRecord } from '../../main/services/plan.service'
import CoverImage from './CoverImage'

function planToText(plan: PlanRecord): string {
  return [
    `【方案】${plan.title}`,
    `目标人群：${plan.audience}`,
    `开头钩子：${plan.hook}`,
    '三段结构：',
    ...plan.structure.map((s, i) => `${i + 1}. ${s}`),
    `引用素材：${plan.references.join('；') || '无'}`,
    `结尾行动：${plan.cta}`
  ].join('\n')
}

export default function PlanPanel({ projectId }: { projectId: string }) {
  const { plans, generating, error, loadByProject, generate } = usePlanStore()
  const [source, setSource] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)

  useEffect(() => {
    setSource('')
    void loadByProject(projectId)
  }, [projectId, loadByProject])

  const handleGenerate = async () => {
    await generate(projectId, source)
  }

  const handleCopy = async (plan: PlanRecord) => {
    await navigator.clipboard.writeText(planToText(plan))
    setCopiedId(plan.id)
    setTimeout(() => setCopiedId(null), 1500)
  }

  return (
    <div className="panel">
      <h2>策划方案</h2>
      <textarea
        className="input textarea"
        placeholder="粘贴素材（超 10000 字自动截断）"
        value={source}
        onChange={(e) => setSource(e.target.value)}
      />
      {error && <div className="error">{error}</div>}
      <button className="btn" onClick={handleGenerate} disabled={generating}>
        {generating ? '生成中…' : '生成策划方案'}
      </button>

      {plans.map((plan) => (
        <div key={plan.id} className="plan-card">
          <div className="plan-title">{plan.title}</div>
          <div className="plan-row">目标人群：{plan.audience}</div>
          <div className="plan-row">开头钩子：{plan.hook}</div>
          <div className="plan-row">结构：</div>
          <ul className="plan-structure">
            {plan.structure.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
          <div className="plan-row">引用素材：{plan.references.join('；') || '无'}</div>
          <div className="plan-row">结尾行动：{plan.cta}</div>
          <button className="btn btn-ghost" onClick={() => handleCopy(plan)}>
            {copiedId === plan.id ? '已复制' : '复制方案文本'}
          </button>
          <CoverImage
            planId={plan.id}
            projectId={projectId}
            prompt={`${plan.title}，${plan.hook}`}
          />
        </div>
      ))}
    </div>
  )
}
