import { useEffect, useMemo, useState } from 'react'
import { useProjectStore } from '../store/project.store'
import type { ImageRecord } from '../../main/services/image.service'
import type { PlanRecord } from '../../main/services/plan.service'
import type { ChatRecord } from '../../main/services/chat.service'

interface Group {
  projectId: string
  images: ImageRecord[]
  plans: PlanRecord[]
  chats: ChatRecord[]
}

function statusText(status?: string): string {
  switch (status) {
    case 'done':
      return '完成'
    case 'cancelled':
      return '已取消'
    case 'error':
      return '错误'
    case 'streaming':
      return '进行中'
    default:
      return ''
  }
}

export default function MaterialLibrary() {
  const projects = useProjectStore((s) => s.projects)
  const [images, setImages] = useState<ImageRecord[]>([])
  const [plans, setPlans] = useState<PlanRecord[]>([])
  const [chats, setChats] = useState<ChatRecord[]>([])
  const [dataUrls, setDataUrls] = useState<Record<string, string>>({})

  useEffect(() => {
    void (async () => {
      const [imgList, planList, chatList] = await Promise.all([
        window.imageApi.listAll(),
        Promise.all(projects.map((p) => window.planApi.list(p.id))).then((r) => r.flat()),
        Promise.all(projects.map((p) => window.chatApi.history(p.id))).then((r) => r.flat())
      ])
      const urls: Record<string, string> = {}
      for (const r of imgList) {
        urls[r.id] = await window.imageApi.dataUrl(r.file)
      }
      setImages(imgList)
      setPlans(planList)
      setChats(chatList)
      setDataUrls(urls)
    })()
  }, [projects])

  const nameOf = useMemo(() => {
    const map = new Map(projects.map((p) => [p.id, p.name]))
    return (id: string) => map.get(id) ?? '未归属项目'
  }, [projects])

  const groups = useMemo<Group[]>(() => {
    const ids = new Set<string>()
    images.forEach((r) => ids.add(r.projectId))
    plans.forEach((r) => ids.add(r.projectId))
    chats.forEach((r) => ids.add(r.projectId))
    return [...ids].map((pid) => ({
      projectId: pid,
      images: images.filter((r) => r.projectId === pid),
      plans: plans.filter((r) => r.projectId === pid),
      chats: chats
        .filter((r) => r.projectId === pid)
        .sort((a, b) => a.createdAt - b.createdAt)
    }))
  }, [images, plans, chats])

  const fmt = (ts: number) => new Date(ts).toLocaleString('zh-CN')

  if (groups.length === 0) {
    return (
      <div className="empty">
        暂无素材。生成方案、对话或出图后，这里会按项目汇总展示。
      </div>
    )
  }

  return (
    <div className="project-page">
      {groups.map((g) => (
        <section key={g.projectId} className="panel">
          <h2>
            {nameOf(g.projectId)}（图 {g.images.length} · 方案 {g.plans.length} · 对话{' '}
            {g.chats.length}）
          </h2>

          {g.plans.length > 0 && (
            <div className="archive-col">
              {g.plans.map((p) => (
                <div key={p.id} className="plan-card">
                  <div className="plan-title">{p.title}</div>
                  <div className="plan-row">目标人群：{p.audience}</div>
                  <div className="plan-row">开头钩子：{p.hook}</div>
                  <ul className="plan-structure">
                    {p.structure.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                  <div className="plan-row">引用素材：{p.references.join('；') || '无'}</div>
                  <div className="plan-row">结尾行动：{p.cta}</div>
                  <div className="project-meta">{fmt(p.createdAt)}</div>
                </div>
              ))}
            </div>
          )}

          {g.chats.length > 0 && (
            <div className="archive-col">
              {g.chats.map((m) => (
                <div key={m.id} className={`chat-msg ${m.role}`}>
                  <div className="chat-bubble">{m.content}</div>
                  <div className="chat-meta">
                    {m.role === 'user' ? '我' : '助手'} · {fmt(m.createdAt)}
                    {m.status ? ` · ${statusText(m.status)}` : ''}
                  </div>
                </div>
              ))}
            </div>
          )}

          {g.images.length > 0 && (
            <div className="material-grid">
              {g.images.map((r) => (
                <div key={r.id} className="material-card">
                  <img className="cover-img" src={dataUrls[r.id]} alt="封面图" />
                  <div className="material-meta">
                    <div className="plan-row">{r.prompt}</div>
                    <div className="project-meta">
                      {r.model} · {fmt(r.createdAt)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      ))}
    </div>
  )
}
