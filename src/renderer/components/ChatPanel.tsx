import { useEffect, useRef, useState } from 'react'
import { useChatStore } from '../store/chat.store'

interface ChatPanelProps {
  projectId: string
}

export default function ChatPanel({ projectId }: ChatPanelProps) {
  const { messages, sending, subscribe, loadHistory, send, cancel } = useChatStore()
  const [text, setText] = useState('')
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    subscribe()
    void loadHistory(projectId)
  }, [subscribe, loadHistory, projectId])

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [messages])

  const handleSend = async () => {
    const value = text.trim()
    if (!value || sending) return
    setText('')
    await send(projectId, value)
  }

  return (
    <div className="chat-panel">
      <div className="chat-list" ref={listRef}>
        {messages.length === 0 && (
          <div className="empty">开始对话，通道已打通。</div>
        )}
        {messages.map((m) => (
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
      <div className="chat-input-bar">
        <input
          className="input"
          placeholder="输入消息…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleSend()
          }}
          disabled={sending}
        />
        {sending ? (
          <button className="btn btn-danger" onClick={() => cancel(projectId)}>
            取消
          </button>
        ) : (
          <button className="btn" onClick={handleSend}>
            发送
          </button>
        )}
      </div>
    </div>
  )
}
