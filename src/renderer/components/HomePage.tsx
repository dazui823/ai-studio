import { useEffect, useState } from 'react'
import { useProjectStore } from '../store/project.store'
import { useUiStore } from '../store/ui.store'
import type { ImageRecord } from '../../main/services/image.service'

export default function HomePage() {
  const projects = useProjectStore((s) => s.projects)
  const select = useProjectStore((s) => s.select)
  const setView = useUiStore((s) => s.setView)
  const [images, setImages] = useState<ImageRecord[]>([])
  const [dataUrls, setDataUrls] = useState<Record<string, string>>({})

  useEffect(() => {
    void (async () => {
      const list = await window.imageApi.listAll()
      const urls: Record<string, string> = {}
      for (const r of list) {
        urls[r.id] = await window.imageApi.dataUrl(r.file)
      }
      setImages(list)
      setDataUrls(urls)
    })()
  }, [])

  const recent = [...images].sort((a, b) => b.createdAt - a.createdAt).slice(0, 6)
  const fmt = (ts: number) => new Date(ts).toLocaleDateString('zh-CN')

  const openProject = (id: string) => {
    select(id)
    setView('项目')
  }

  return (
    <div className="project-page">
      <div className="home-stats">
        <div className="stat-card">
          <div className="stat-num">{projects.length}</div>
          <div className="plan-row">项目</div>
        </div>
        <div className="stat-card">
          <div className="stat-num">{images.length}</div>
          <div className="plan-row">封面图</div>
        </div>
      </div>

      <div className="home-quick">
        <button className="btn" onClick={() => setView('项目')}>
          去项目
        </button>
        <button className="btn btn-ghost" onClick={() => setView('素材库')}>
          素材库
        </button>
        <button className="btn btn-ghost" onClick={() => setView('对话')}>
          对话
        </button>
      </div>

      <section className="panel">
        <h2>最近项目</h2>
        {projects.length === 0 ? (
          <div className="empty">还没有项目，去「项目」页新建一个。</div>
        ) : (
          <ul className="project-list">
            {projects.map((p) => (
              <li key={p.id} className="project-item" onClick={() => openProject(p.id)}>
                <div className="project-name">{p.name}</div>
                <div className="project-meta">创建于 {fmt(p.createdAt)}</div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel">
        <h2>最近封面图</h2>
        {recent.length === 0 ? (
          <div className="empty">还没有封面图，生成方案后可出图。</div>
        ) : (
          <div className="material-grid">
            {recent.map((r) => (
              <div key={r.id} className="material-card" onClick={() => setView('素材库')}>
                <img className="cover-img" src={dataUrls[r.id]} alt="封面图" />
                <div className="plan-row">{r.prompt}</div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
