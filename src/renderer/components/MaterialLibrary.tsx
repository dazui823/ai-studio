import { useEffect, useMemo, useState } from 'react'
import { useProjectStore } from '../store/project.store'
import type { ImageRecord } from '../../main/services/image.service'
import type { PlanRecord } from '../../main/services/plan.service'
import type { ChatRecord } from '../../main/services/chat.service'
import type { AssetItem } from '../../main/services/asset.service'

type Tab = '素材' | '归档'
type Filter = '全部' | '视频' | '图片'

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

function mmss(ms: number): string {
  if (!ms) return '--'
  const total = Math.round(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

function mb(size: number): string {
  if (!size) return '--'
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

export default function MaterialLibrary() {
  const projects = useProjectStore((s) => s.projects)
  const [tab, setTab] = useState<Tab>('素材')
  const [filter, setFilter] = useState<Filter>('全部')
  const [assets, setAssets] = useState<AssetItem[]>([])
  const [plans, setPlans] = useState<PlanRecord[]>([])
  const [chats, setChats] = useState<ChatRecord[]>([])
  const [images, setImages] = useState<ImageRecord[]>([])
  const [hint, setHint] = useState('')

  const loadAssets = async () => {
    const list = await window.assetApi.list()
    setAssets(list)
  }

  useEffect(() => {
    void (async () => {
      const [planList, chatList, imgList] = await Promise.all([
        Promise.all(projects.map((p) => window.planApi.list(p.id))).then((r) => r.flat()),
        Promise.all(projects.map((p) => window.chatApi.history(p.id))).then((r) => r.flat()),
        window.imageApi.listAll()
      ])
      setPlans(planList)
      setChats(chatList)
      setImages(imgList)
      await loadAssets()
    })()
  }, [projects])

  const nameOf = useMemo(() => {
    const map = new Map(projects.map((p) => [p.id, p.name]))
    return (id: string) => map.get(id) ?? '未归属项目'
  }, [projects])

  /** 生成图能对应回项目，素材卡上标一下。 */
  const imageProject = useMemo(() => {
    const map = new Map(images.map((i) => [i.id, i.projectId]))
    return (id: string) => map.get(id) ?? ''
  }, [images])

  const shown = useMemo(
    () => (filter === '全部' ? assets : assets.filter((a) => a.kind === (filter === '视频' ? 'video' : 'image'))),
    [assets, filter]
  )

  const videoCount = assets.filter((a) => a.kind === 'video').length
  const imageCount = assets.filter((a) => a.kind === 'image').length

  const fmt = (ts: number) => new Date(ts).toLocaleString('zh-CN')

  const removeAsset = async (item: AssetItem) => {
    const tip =
      item.id.startsWith('img-')
        ? `从素材库移除这张图？（原图文件不会被删除）`
        : `删除「${item.title}」？文件会一起删掉，删了找不回来。`
    if (!window.confirm(tip)) return
    try {
      const next = await window.assetApi.remove(item.id)
      setAssets(next)
      setHint('')
    } catch (err) {
      setHint((err as Error).message.replace(/^ASSET_[A-Z]+:/, ''))
    }
  }

  const openAsset = async (item: AssetItem) => {
    try {
      await window.assetApi.open(item.id)
    } catch (err) {
      setHint((err as Error).message.replace(/^ASSET_[A-Z]+:/, ''))
    }
  }

  const archiveGroups = useMemo(() => {
    const ids = new Set<string>()
    plans.forEach((r) => ids.add(r.projectId))
    chats.forEach((r) => ids.add(r.projectId))
    return [...ids].map((pid) => ({
      projectId: pid,
      plans: plans.filter((r) => r.projectId === pid),
      chats: chats
        .filter((r) => r.projectId === pid)
        .sort((a, b) => a.createdAt - b.createdAt)
    }))
  }, [plans, chats])

  return (
    <div className="project-page">
      <div className="asset-toolbar">
        <div className="asset-tabs">
          <button
            type="button"
            className={`asset-tab${tab === '素材' ? ' active' : ''}`}
            onClick={() => setTab('素材')}
          >
            素材（{assets.length}）
          </button>
          <button
            type="button"
            className={`asset-tab${tab === '归档' ? ' active' : ''}`}
            onClick={() => setTab('归档')}
          >
            方案与对话（{plans.length + chats.length}）
          </button>
        </div>
        {tab === '素材' && (
          <div className="asset-tabs">
            {(['全部', '视频', '图片'] as Filter[]).map((f) => (
              <button
                key={f}
                type="button"
                className={`asset-tab${filter === f ? ' active' : ''}`}
                onClick={() => setFilter(f)}
              >
                {f}
                {f === '视频' ? ` ${videoCount}` : f === '图片' ? ` ${imageCount}` : ''}
              </button>
            ))}
          </div>
        )}
      </div>

      {hint && <div className="chat-hint">{hint}</div>}

      {tab === '素材' ? (
        shown.length === 0 ? (
          <div className="empty">
            素材库还是空的。录一段屏、在剪辑页导出竖屏成片或保存封面，都会自动收进来。
          </div>
        ) : (
          <div className="asset-grid">
            {shown.map((item) => (
              <div key={item.id} className="asset-card">
                {item.kind === 'video' ? (
                  <video
                    className="asset-video"
                    src={`media:///${item.file.replace(/\\/g, '/')}`}
                    controls
                    preload="metadata"
                  />
                ) : (
                  <img
                    className="asset-image"
                    src={`media:///${item.file.replace(/\\/g, '/')}`}
                    alt={item.title}
                  />
                )}
                <div className="asset-info">
                  <div className="asset-title" title={item.title}>
                    {item.title}
                  </div>
                  <div className="asset-meta">
                    <span className="asset-tag">{item.origin}</span>
                    {item.kind === 'video' && <span>{mmss(item.durationMs)}</span>}
                    <span>{mb(item.size)}</span>
                    {imageProject(item.id) && (
                      <span>{nameOf(imageProject(item.id))}</span>
                    )}
                  </div>
                  <div className="asset-time">{fmt(item.createdAt)}</div>
                  <div className="asset-ops">
                    <button type="button" onClick={() => void openAsset(item)}>
                      打开
                    </button>
                    <button type="button" className="danger" onClick={() => void removeAsset(item)}>
                      删除
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
      ) : archiveGroups.length === 0 ? (
        <div className="empty">还没有策划方案或对话记录。</div>
      ) : (
        archiveGroups.map((g) => (
          <section key={g.projectId} className="panel">
            <h2>
              {nameOf(g.projectId)}（方案 {g.plans.length} · 对话 {g.chats.length}）
            </h2>

            {g.plans.length > 0 && (
              <div className="archive-col">
                {g.plans.map((p) => (
                  <div key={p.id} className="plan-card">
                    <div className="plan-title">{p.title}</div>
                    <div className="plan-row">目标人群：{p.audience}</div>
                    <div className="plan-row">{p.hook}</div>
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
          </section>
        ))
      )}
    </div>
  )
}