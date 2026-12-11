import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { useChatStore } from '../store/chat.store'

interface ChatPanelProps {
  projectId: string
}

/** 单条消息最多带图数量，与主进程 MAX_IMAGES 保持一致。 */
const MAX_IMAGES = 4

interface PendingImage {
  id: string
  dataUrl: string
}

let pendingSeq = 0

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => resolve('')
    reader.readAsDataURL(file)
  })
}

export default function ChatPanel({ projectId }: ChatPanelProps) {
  const { messages, sending, subscribe, loadHistory, send, cancel } = useChatStore()
  const [text, setText] = useState('')
  const [pending, setPending] = useState<PendingImage[]>([])
  const [hint, setHint] = useState('')
  const [preview, setPreview] = useState('')
  const previewAt = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    subscribe()
    void loadHistory(projectId)
    setPending([])
    setHint('')
  }, [subscribe, loadHistory, projectId])

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [messages])

  useEffect(() => {
    if (!preview) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPreview('')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [preview])

  /** 记录打开时间，挡掉双击时第二下立刻把遮罩关掉。 */
  const openPreview = (src: string) => {
    previewAt.current = Date.now()
    setPreview(src)
  }

  const closePreview = () => {
    if (Date.now() - previewAt.current < 250) return
    setPreview('')
  }

  const addImages = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith('image/'))
    if (images.length === 0) return
    const room = MAX_IMAGES - pending.length
    if (room <= 0) {
      setHint(`单条消息最多 ${MAX_IMAGES} 张图片`)
      return
    }
    const picked = images.slice(0, room)
    setHint(images.length > room ? `最多 ${MAX_IMAGES} 张，已带上前 ${room} 张` : '')
    const loaded = await Promise.all(picked.map((f) => readAsDataUrl(f)))
    const next = loaded
      .filter((url) => Boolean(url))
      .map((dataUrl) => ({ id: `p-${Date.now()}-${pendingSeq++}`, dataUrl }))
    setPending((prev) => [...prev, ...next])
  }

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const files: File[] = []
    for (const item of Array.from(e.clipboardData.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length > 0) {
      e.preventDefault()
      void addImages(files)
    }
  }

  const handleSend = async () => {
    const value = text.trim()
    if (sending) return
    if (!value && pending.length === 0) return
    const images = pending.map((p) => p.dataUrl)
    setText('')
    setPending([])
    setHint('')
    await send(projectId, value, images)
  }

  const removePending = (id: string) => {
    setPending((prev) => prev.filter((p) => p.id !== id))
  }

  return (
    <div className="chat-panel">
      <div className="chat-list" ref={listRef}>
        {messages.length === 0 && (
          <div className="empty">
            开始对话。可以直接 Ctrl+V 粘贴截图，或点「图片」选文件。
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`chat-msg ${m.role}`}>
            <div className="chat-bubble">
              {m.images && m.images.length > 0 && (
                <div className="chat-images">
                  {m.images.map((src, i) => (
                    <img
                      key={i}
                      src={src}
                      alt={`图片${i + 1}`}
                      className="chat-image"
                      title="点击查看大图"
                      onClick={() => openPreview(src)}
                    />
                  ))}
                </div>
              )}
              {m.content || m.status === 'streaming' ? (
                <div className="chat-text">
                  {m.content}
                  {m.status === 'streaming' ? '…' : ''}
                </div>
              ) : null}
            </div>
            <div className="chat-meta">
              {m.role === 'user' ? '我' : '助手'}
              {m.status ? ` · ${m.status}` : ''}
            </div>
          </div>
        ))}
      </div>

      {pending.length > 0 && (
        <div className="chat-pending">
          {pending.map((p) => (
            <div className="chat-pending-item" key={p.id}>
              <img src={p.dataUrl} alt="待发送图片" />
              <button type="button" onClick={() => removePending(p.id)} title="移除">
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {hint && <div className="chat-hint">{hint}</div>}

      <div className="chat-input-bar">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            void addImages(files)
            e.target.value = ''
          }}
        />
        <button
          className="btn btn-ghost"
          type="button"
          onClick={() => fileRef.current?.click()}
          disabled={sending}
          title="选择图片（也可以直接 Ctrl+V 粘贴截图）"
        >
          图片
        </button>
        <input
          className="input"
          placeholder="输入消息…（可粘贴截图）"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onPaste={handlePaste}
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

      {preview && (
        <div className="img-viewer" onClick={closePreview}>
          <img src={preview} alt="预览" onClick={(e) => e.stopPropagation()} />
          <div className="img-viewer-tip">点击空白处或按 Esc 关闭</div>
        </div>
      )}
    </div>
  )
}