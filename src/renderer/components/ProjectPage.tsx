import { useState } from 'react'
import { useProjectStore } from '../store/project.store'
import { NewProjectInputSchema } from '../shared/types/project'
import PlanPanel from './PlanPanel'
import ChatPanel from './ChatPanel'

/** Windows / POSIX 都认：取路径最后一段当项目名 */
function baseName(p: string): string {
  const seg = p.split(/[\\/]/).filter(Boolean)
  return seg[seg.length - 1] ?? p
}

/** 只显示最后两级，太长会撑破卡片 */
function shortPath(p: string): string {
  const seg = p.split(/[\\/]/).filter(Boolean)
  if (seg.length <= 2) return p
  return '…\\' + seg.slice(-2).join('\\')
}

export default function ProjectPage() {
  const { projects, activeId, select, create, removeByIds, setFolder, openFolder } = useProjectStore()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [folderInput, setFolderInput] = useState('')
  const [error, setError] = useState('')

  const handleCreate = async () => {
    const parsed = NewProjectInputSchema.safeParse({ name, description, folder: folderInput })
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? '输入不合法')
      return
    }
    try {
      await create(parsed.data)
      setName('')
      setDescription('')
      setFolderInput('')
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败')
    }
  }

  /** 选文件夹 → 用文件夹名当项目名，直接建好 */
  const handleCreateFromFolder = async () => {
    try {
      const picked = await window.dbApi.pickFolder()
      if (!picked) return
      const n = baseName(picked)
      const parsed = NewProjectInputSchema.safeParse({ name: n, description: '', folder: picked })
      if (!parsed.success) {
        setError(parsed.error.issues[0]?.message ?? '项目名不合法')
        return
      }
      await create(parsed.data)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败')
    }
  }

  const handlePickFolderOnly = async () => {
    const picked = await window.dbApi.pickFolder()
    if (!picked) return
    setFolderInput(picked)
    if (!name) setName(baseName(picked))
  }

  const handleRemoveActive = async () => {
    if (!activeId) return
    try {
      await removeByIds([activeId])
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除失败')
    }
  }

  const handleBindFolder = async (id: string) => {
    const picked = await window.dbApi.pickFolder()
    if (!picked) return
    try {
      await setFolder(id, picked)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '绑定失败')
    }
  }

  const handleOpenFolder = async (p: string) => {
    const r = await openFolder(p)
    if (!r.ok) setError(r.error ?? '打不开这个文件夹')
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

        <div className="proj-folder-row">
          <div className="proj-folder-value">
            {folderInput ? shortPath(folderInput) : '未绑文件夹（导出会默认存桌面）'}
          </div>
          <button className="btn btn-ghost" onClick={() => void handlePickFolderOnly()}>
            选文件夹
          </button>
          {folderInput && (
            <button className="btn btn-ghost" onClick={() => setFolderInput('')}>
              清掉
            </button>
          )}
        </div>

        {error && <div className="error">{error}</div>}
        <div className="proj-create-row">
          <button className="btn" onClick={() => void handleCreate()}>
            创建项目
          </button>
          <button className="btn btn-ghost" onClick={() => void handleCreateFromFolder()}>
            📁 通过本地文件夹创建项目
          </button>
        </div>
        <div className="proj-tip">
          绑定的文件夹以后就是导出 / 导入的默认目录，文件直接落在那儿，不用每次到处找。
        </div>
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
                <div className="proj-folder-line">
                  {p.folder ? (
                    <>
                      <span className="proj-folder-path" title={p.folder}>
                        {shortPath(p.folder)}
                      </span>
                      <button
                        className="proj-mini-btn"
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleOpenFolder(p.folder as string)
                        }}
                      >
                        打开
                      </button>
                    </>
                  ) : (
                    <span className="proj-folder-none">没绑文件夹</span>
                  )}
                </div>
                <div className="project-meta">创建于 {new Date(p.createdAt).toLocaleString()}</div>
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

            <div className="proj-folder-row">
              <div className="proj-folder-value">
                {active.folder ? active.folder : '没绑文件夹'}
              </div>
              <button className="btn btn-ghost" onClick={() => void handleBindFolder(active.id)}>
                {active.folder ? '换文件夹' : '绑文件夹'}
              </button>
              {active.folder && (
                <button className="btn btn-ghost" onClick={() => void handleOpenFolder(active.folder as string)}>
                  打开
                </button>
              )}
            </div>

            <button className="btn btn-danger" onClick={() => void handleRemoveActive()}>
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