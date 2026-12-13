import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useChatStore } from '../store/chat.store'

interface ChatPanelProps {
  projectId: string
  /** 当前所在页面的上下文（模块说明 + 数据摘要），只随请求发给模型，不进对话记录。 */
  scope?: string
}

/** 单条消息最多带图数量，与主进程 MAX_IMAGES 保持一致。 */
const MAX_IMAGES = 4

/** 单条消息最多挂几个文件。 */
const MAX_FILES = 3
/** 单个文件体积上限，和知识库导入保持一致。 */
const MAX_FILE_BYTES = 20 * 1024 * 1024
/** 单个文件注入对话的字数上限，防止撑爆上下文。 */
const MAX_ATTACH_CHARS = 12000
/** 附件区与用户正文的分隔符，渲染时据此拆开。 */
const ATTACH_SEP = '\n\n----\n\n'

const FILE_ACCEPT = '.txt,.md,.markdown,.log,.csv,.json,.pdf,.docx'

interface PendingImage {
  id: string
  dataUrl: string
}

interface PendingFile {
  id: string
  name: string
  text: string
  chars: number
  truncated: boolean
}

/** 把消息拆成「附件正文」和「用户输入」两段。 */
function splitContent(content: string): { attach: string; body: string } {
  const idx = content.lastIndexOf(ATTACH_SEP)
  if (idx < 0) return { attach: '', body: content }
  return { attach: content.slice(0, idx), body: content.slice(idx + ATTACH_SEP.length) }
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

export default function ChatPanel({ projectId, scope }: ChatPanelProps) {
  const { messages, sending, subscribe, loadHistory, send, cancel, removeMessage, regenerate, starMessage } =
    useChatStore()
  const [text, setText] = useState('')
  const [pending, setPending] = useState<PendingImage[]>([])
  const [files, setFiles] = useState<PendingFile[]>([])
  const [hint, setHint] = useState('')
  const [preview, setPreview] = useState('')
  const [copiedId, setCopiedId] = useState('')
  const [quote, setQuote] = useState('')
  const [onlyStarred, setOnlyStarred] = useState(false)
  /** 当前展开的知识库出处，格式 `${消息id}-${序号}`。 */
  const [openRef, setOpenRef] = useState('')
  const previewAt = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const docRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    subscribe()
    void loadHistory(projectId)
    setPending([])
    setFiles([])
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

  const addFiles = async (picked: File[]) => {
    if (picked.length === 0) return
    const room = MAX_FILES - files.length
    if (room <= 0) {
      setHint(`单条消息最多 ${MAX_FILES} 个文件`)
      return
    }
    const list = picked.slice(0, room)
    if (picked.length > room) setHint(`最多 ${MAX_FILES} 个，只带上前 ${room} 个`)
    else setHint('')

    for (const f of list) {
      if (f.size > MAX_FILE_BYTES) {
        setHint(`${f.name} 超过 20MB，换个小点的`)
        continue
      }
      try {
        const data = new Uint8Array(await f.arrayBuffer())
        const res = await window.kbApi.extractFile({ fileName: f.name, data })
        const full = res.text.trim()
        const truncated = full.length > MAX_ATTACH_CHARS
        const body = truncated ? full.slice(0, MAX_ATTACH_CHARS) : full
        setFiles((prev) => [
          ...prev,
          {
            id: `f-${Date.now()}-${pendingSeq++}`,
            name: res.fileName || f.name,
            text: body,
            chars: full.length,
            truncated
          }
        ])
      } catch (err) {
        setHint(`${f.name}：${(err as Error).message.replace(/^KB_[A-Z]+:/, '')}`)
      }
    }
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
    if (!value && pending.length === 0 && files.length === 0 && !quote) return
    const images = pending.map((p) => p.dataUrl)
    const blocks: string[] = []
    if (files.length > 0) {
      blocks.push(
        files
          .map(
            (f) =>
              `【附件：${f.name}】${f.truncated ? `（原文 ${f.chars} 字，已截断）` : ''}\n${f.text}`
          )
          .join('\n\n')
      )
    }
    if (quote) blocks.push(`【引用：上一条回答】\n${quote}`)
    const attach = blocks.join('\n\n')
    const payload = attach ? `${attach}${ATTACH_SEP}${value}` : value
    setText('')
    setPending([])
    setFiles([])
    setQuote('')
    setHint('')
    await send(projectId, payload, images, scope)
  }

  const removeFile = (id: string) => {
    setFiles((prev) => prev.filter((f) => f.id !== id))
  }

  const copyMessage = async (id: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content)
      setCopiedId(id)
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? '' : cur)), 1500)
    } catch {
      setHint('复制失败，系统剪贴板不可用')
    }
  }

  const exportMessage = async (content: string) => {
    const now = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    const name = `回答-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
    try {
      const res = await window.chatApi.exportMd({ name, content })
      if (res.status === 'ok') setHint(`已导出到 ${res.path}`)
    } catch (err) {
      setHint(`导出失败：${(err as Error).message}`)
    }
  }

  /** 只有最后一条助手消息能给「重答」按钮。 */
  const lastAssistantId = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant' && messages[i].status === 'done') return messages[i].id
    }
    return ''
  })()

  const removePending = (id: string) => {
    setPending((prev) => prev.filter((p) => p.id !== id))
  }

  const shown = onlyStarred ? messages.filter((m) => m.starred) : messages
  const starredCount = messages.filter((m) => m.starred).length

  return (
    <div className="chat-panel">
      <div className="chat-toolbar">
        <label className="chat-filter">
          <input
            type="checkbox"
            checked={onlyStarred}
            onChange={(e) => setOnlyStarred(e.target.checked)}
          />
          只看收藏（{starredCount}）
        </label>
      </div>
      <div className="chat-list" ref={listRef}>
        {shown.length === 0 && (
          <div className="empty">
            {onlyStarred
              ? '这个项目还没有收藏的回答。点回答下方的「收藏」标记一条。'
              : '开始对话。可以直接 Ctrl+V 粘贴截图，点「图片」选图，或点「文件」挂 txt / md / pdf / docx。'}
          </div>
        )}
        {shown.map((m) => {
          const { attach, body } = splitContent(m.content || '')
          return (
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
                {attach && <div className="chat-attach">{attach}</div>}
                {body || m.status === 'streaming' ? (
                  <div className={`chat-text${m.role === 'assistant' ? ' md' : ''}`}>
                    {m.role === 'assistant' ? (
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{body}</ReactMarkdown>
                    ) : (
                      body
                    )}
                    {m.status === 'streaming' ? '…' : ''}
                  </div>
                ) : null}
                {m.role === 'assistant' && m.unverified && m.unverified.length > 0 && (
                  <div className="chat-warn" title="程序把回答里的数字和知识库原文逐一比对过">
                    ⚠ 这段话里的数字 {m.unverified.join('、')} 在知识库资料中找不到，可能是模型编的，
                    请核对后再用。
                  </div>
                )}
                {m.role === 'assistant' && m.refs && m.refs.length > 0 && (
                  <div className="chat-refs">
                    <div className="chat-refs-title">参考来源</div>
                    {m.refs.map((r, i) => {
                      const key = `${m.id}-${i}`
                      const open = openRef === key
                      return (
                        <div className="chat-ref-item" key={key}>
                          <button
                            type="button"
                            className="chat-ref-head"
                            onClick={() => setOpenRef(open ? '' : key)}
                            title="点击查看命中的原文片段"
                          >
                            <span className="chat-ref-no">【{i + 1}】</span>
                            <span className="chat-ref-doc">
                              《{r.docTitle}》第 {r.index + 1} 段
                            </span>
                            <span className="chat-ref-toggle">{open ? '收起' : '看原文'}</span>
                          </button>
                          {open && <div className="chat-ref-body">{r.text}</div>}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
              <div className="chat-meta">
                <span>
                  {m.role === 'user' ? '我' : '助手'}
                  {m.status ? ` · ${m.status}` : ''}
                </span>
                {m.role === 'assistant' && m.status === 'done' && (
                  <span className="chat-ops">
                    <button type="button" onClick={() => void copyMessage(m.id, body)}>
                      {copiedId === m.id ? '已复制' : '复制'}
                    </button>
                    {m.id === lastAssistantId && (
                      <button
                        type="button"
                        disabled={sending}
                        onClick={() => void regenerate(projectId, scope)}
                        title="用同一个问题让模型重新回答"
                      >
                        重答
                      </button>
                    )}
                    <button type="button" onClick={() => void exportMessage(body)}>
                      导出
                    </button>
                    <button
                      type="button"
                      onClick={() => void setQuote(body)}
                      title="把这条回答引用进下一条提问"
                    >
                      追问
                    </button>
                    <button
                      type="button"
                      onClick={() => void starMessage(m.id, !m.starred)}
                      title="收藏这条回答，可用顶部「只看收藏」筛出来"
                    >
                      {m.starred ? '已收藏' : '收藏'}
                    </button>
                    <button type="button" onClick={() => void removeMessage(m.id)}>
                      删除
                    </button>
                  </span>
                )}
              </div>
            </div>
          )
        })}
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
      {files.length > 0 && (
        <div className="chat-files">
          {files.map((f) => (
            <div className="chat-file-item" key={f.id} title={f.name}>
              <span className="chat-file-name">{f.name}</span>
              <span className="chat-file-meta">
                {f.chars} 字{f.truncated ? '（已截断）' : ''}
              </span>
              <button type="button" onClick={() => removeFile(f.id)} title="移除">
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {quote && (
        <div className="chat-quote">
          <span className="chat-quote-tag">引用上一条回答</span>
          <span className="chat-quote-text">{quote.slice(0, 60).replace(/\s+/g, ' ')}…</span>
          <button type="button" onClick={() => setQuote('')} title="取消引用">
            ×
          </button>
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
            const picked = Array.from(e.target.files ?? [])
            void addImages(picked)
            e.target.value = ''
          }}
        />
        <input
          ref={docRef}
          type="file"
          accept={FILE_ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? [])
            void addFiles(picked)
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
        <button
          className="btn btn-ghost"
          type="button"
          onClick={() => docRef.current?.click()}
          disabled={sending}
          title="挂文件：txt / md / csv / json / log / pdf / docx，正文会随消息发给模型"
        >
          文件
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