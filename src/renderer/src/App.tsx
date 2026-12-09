const NAV = ['工作台', '项目', '素材库', '对话', '模型设置']

export default function App() {
  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="logo">AI 创作智能体</div>
        <nav className="nav">
          {NAV.map((item) => (
            <div key={item} className="nav-item">
              {item}
            </div>
          ))}
        </nav>
      </aside>
      <main className="main">
        <h1>P0 骨架已启动</h1>
        <p>Electron + React + Vite + TypeScript 最小可运行窗口，后续模块在此基础上叠加。</p>
      </main>
    </div>
  )
}
