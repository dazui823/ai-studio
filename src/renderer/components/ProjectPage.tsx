import { useState } from 'react'
import { useProjectStore } from '../store/project.store'
import { NewProjectInputSchema } from '../shared/types/project'
import PlanPanel from './PlanPanel'
import ChatPanel from './ChatPanel'

export default function ProjectPage() {
  const { projects, activeId, select, create, removeByIds } = useProjectStore()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')

  const handleCreate = async () => {
    const parsed = NewProjectInputSchema.safeParse({ name, description })
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '输入不合法')
      return
    }
    try {
      await create(parsed.data)
      setName('')
      setDescription('')
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败')
    }
  }

  const handleRemoveActive = async () => {
    if (!activeId) return
    try {
      await removeByIds([activeId])
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除失败')
    }
  }

  const active = projects.find((p) => p.id === activeId) ?? null

  return (
    <div className="project-page">
      <div className="panel">
        <h2>新建项目</h2>
        <input
          className="input"
          placeholder="项目名（必填）"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <textarea
          className="input textarea"
          placeholder="描述（可选）"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
        {error && <div className="error">{error}</div>}
        <button className="btn" onClick={handleCreate}>
          创建项目
        </button>
      </div>

      <div className="panel">
        <h2>项目列表（{projects.length}）</h2>
        {projects.length === 0 ? (
          <div className="empty">还没有项目，先在上面建一个。</div>
        ) : (
          <ul className="project-list">
            {projects.map((p) => (
              <li
                key={p.id}
                className={`project-item${p.id === activeId ? ' active' : ''}`}
                onClick={() => select(p.id)}
              >
                <div className="project-name">{p.name}</div>
                <div className="project-desc">{p.description || '（无描述）'}</div>
                <div className="project-meta">
                  创建于 {new Date(p.createdAt).toLocaleString()}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {active && (
        <>
          <div className="panel">
            <h2>当前选中</h2>
            <div className="project-name">{active.name}</div>
            <div className="project-desc">{active.description || '（无描述）'}</div>
            <button className="btn btn-danger" onClick={handleRemoveActive}>
              删除选中项目（先备份再按 id 删）
            </button>
          </div>
          <PlanPanel projectId={active.id} />
          <ChatPanel projectId={active.id} />
        </>
      )}
    </div>
  )
}
