import { useEffect, useRef, useState } from 'react'
import { useChatStore, MAX_MESSAGES } from '../store/chat.store'
import { useUiStore, matchCommand } from '../store/ui.store'
import { useConfigStore } from '../store/config.store'
import { useProjectStore } from '../store/project.store'

export default function FloatAssistant() {
  const [open, setOpen] = useState(false)
  const { messages, sending, subscribe, loadHistory, send, cancel, appendNotice } = useChatStore()
  const { setView } = useUiStore()
  const activeId = useProjectStore((s) => s.activeId)
  const { config, load, saveBallPos } = useConfigStore()
  const [input, setInput] = useState('')
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)

  const drag = useRef({ active: false, dx: 0, dy: 0, moved: false })

  useEffect(() => {
    void load()
    subscribe()
    if (activeId) void loadHistory(activeId)
  }, [load, subscribe, loadHistory, activeId])

  useEffect(() => {
    if (config?.floatBall.x != null && config?.floatBall.y != null) {
      setPos({ x: config.floatBall.x, y: config.floatBall.y })
    }
  }, [config])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = pos ?? { x: window.innerWidth - 72, y: window.innerHeight - 72 }
    drag.current = { active: true, dx: e.clientX - p.x, dy: e.clientY - p.y, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current.active) return
    const x = Math.min(Math.max(e.clientX - drag.current.dx, 0), window.innerWidth - 48)
    const y = Math.min(Math.max(e.clientY - drag.current.dy, 0), window.innerHeight - 48)
    if (Math.abs(e.clientX - (pos?.x ?? 0)) + Math.abs(e.clientY - (pos?.y ?? 0)) > 4) {
      drag.current.moved = true
    }
    setPos({ x, y })
  }

  const onPointerUp = () => {
    if (!drag.current.active) return
    drag.current.active = false
    if (drag.current.moved) {
      if (pos) void saveBallPos(pos)
    } else {
      setOpen((o) => !o)
    }
  }

  const handleSend = async () => {
    const text = input.trim()
    if (!text || sending) return
    if (!activeId) {
      appendNotice('请先在「项目」页新建或选择一个项目。')
      return
    }
    setInput('')
    const cmd = matchCommand(text)
    if (cmd) {
      setView(cmd.view)
      appendNotice(`已为你打开 ${cmd.label}`)
      return
    }
    if (!config?.apiKey.trim()) {
      appendNotice('未配置对话密钥，请先到「模型设置」填写。')
      return
    }
    await send(activeId, text)
  }

  const shown = messages.slice(-MAX_MESSAGES)

  const ballStyle: React.CSSProperties = pos
    ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' }
    : { right: 24, bottom: 24 }

  return (
    <>
      {open && (
        <div className="assistant-panel">
          <div className="assistant-header">
            <span>AI 助手</span>
            <button className="assistant-close" onClick={() => setOpen(false)}>
              ×
            </button>
          </div>
          <div className="assistant-chat">
            {shown.length === 0 && (
              <div className="empty">问点什么，或说「去项目」「模型设置」。</div>
            )}
            {shown.map((m) => (
              <div key={m.id} className={`chat-msg ${m.role}`}>
                <div className="chat-bubble">
                  {m.content}
                  {m.status === 'streaming' ? '…' : ''}
                </div>
                <div className="chat-meta">
                  {m.role === 'user' ? '我' : '助手'}
                  {m.status ? ` · ${m.status}` : ''}
                </div>
              </div>
            ))}
          </div>
          <div className="assistant-input-bar">
            <input
              className="input"
              value={input}
              placeholder="消息或跳转指令"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSend()
              }}
            />
            {sending ? (
              <button className="btn btn-danger" onClick={() => cancel(activeId ?? '')}>
                取消
              </button>
            ) : (
              <button className="btn" onClick={handleSend}>
                发送
              </button>
            )}
          </div>
        </div>
      )}
      <div
        className="assistant-ball"
        style={ballStyle}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
      >
        AI
      </div>
    </>
  )
}
