import { useEffect, useMemo, useState } from 'react'
import { useProjectStore } from '../store/project.store'
import type { ImageRecord } from '../../main/services/image.service'

export default function MaterialLibrary() {
  const projects = useProjectStore((s) => s.projects)
  const [records, setRecords] = useState<ImageRecord[]>([])
  const [dataUrls, setDataUrls] = useState<Record<string, string>>({})

  useEffect(() => {
    void (async () => {
      const list = await window.imageApi.listAll()
      const urls: Record<string, string> = {}
      for (const r of list) {
        urls[r.id] = await window.imageApi.dataUrl(r.file)
      }
      setRecords(list)
      setDataUrls(urls)
    })()
  }, [])

  const nameOf = useMemo(() => {
    const map = new Map(projects.map((p) => [p.id, p.name]))
    return (id: string) => map.get(id) ?? '未归属项目'
  }, [projects])

  const groups = useMemo(() => {
    const byProject = new Map<string, ImageRecord[]>()
    for (const r of records) {
      const arr = byProject.get(r.projectId) ?? []
      arr.push(r)
      byProject.set(r.projectId, arr)
    }
    return [...byProject.entries()]
  }, [records])

  const fmt = (ts: number) => new Date(ts).toLocaleString('zh-CN')

  if (records.length === 0) {
    return (
      <div className="empty">暂无封面图。去项目里生成方案并出图后，这里会汇总展示。</div>
    )
  }

  return (
    <div className="project-page">
      {groups.map(([pid, items]) => (
        <section key={pid} className="panel">
          <h2>
            {nameOf(pid)}（{items.length}）
          </h2>
          <div className="material-grid">
            {items.map((r) => (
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
        </section>
      ))}
    </div>
  )
}
