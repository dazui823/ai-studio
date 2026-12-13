import { useEffect } from 'react'
import ProjectPage from '../components/ProjectPage'
import ChatPanel from '../components/ChatPanel'
import HomePage from '../components/HomePage'
import MaterialLibrary from '../components/MaterialLibrary'
import KnowledgePanel from '../components/KnowledgePanel'
import RecordPanel from '../components/RecordPanel'
import ClipPanel from '../components/ClipPanel'
import SettingsPanel from '../components/SettingsPanel'
import LedgerPanel from '../components/LedgerPanel'
import EntryPanel from '../components/EntryPanel'
import FloatAssistant from '../components/FloatAssistant'
import { useProjectStore } from '../store/project.store'
import { useUiStore, type ViewKey } from '../store/ui.store'

function ChatView() {
  const activeId = useProjectStore((s) => s.activeId)
  if (!activeId) return <div className="placeholder">请先在「项目」页新建或选择一个项目。</div>
  return <ChatPanel projectId={activeId} />
}

const NAV: ViewKey[] = [
  '工作台',
  '录入',
  '账本',
  '项目',
  '素材库',
  '录制',
  '剪辑',
  '知识库',
  '对话',
  '模型设置'
]

export default function App() {
  const view = useUiStore((s) => s.view)
  const setView = useUiStore((s) => s.setView)
  const init = useProjectStore((s) => s.init)

  useEffect(() => {
    void init()
  }, [init])

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="logo">AI 创作智能体</div>
        <nav className="nav">
          {NAV.map((item) => (
            <div
              key={item}
              className={`nav-item${item === view ? ' active' : ''}`}
              onClick={() => setView(item)}
            >
              {item}
            </div>
          ))}
        </nav>
      </aside>
      <main className="main">
        {view === '工作台' ? (
          <HomePage />
        ) : view === '账本' ? (
          <LedgerPanel />
        ) : view === '录入' ? (
          <EntryPanel />
        ) : view === '项目' ? (
          <ProjectPage />
        ) : view === '素材库' ? (
          <MaterialLibrary />
        ) : view === '录制' ? (
          <RecordPanel />
        ) : view === '剪辑' ? (
          <ClipPanel />
        ) : view === '知识库' ? (
          <KnowledgePanel />
        ) : view === '对话' ? (
          <ChatView />
        ) : view === '模型设置' ? (
          <SettingsPanel />
        ) : (
          <div className="placeholder">「{view}」模块在后续阶段接入。</div>
        )}
      </main>
      <FloatAssistant />
    </div>
  )
}
