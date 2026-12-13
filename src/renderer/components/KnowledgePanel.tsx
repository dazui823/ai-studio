import { useEffect, useRef, useState } from 'react'
import { useKnowledgeStore } from '../store/knowledge.store'

/** 去掉 IPC 包装前缀和内部错误码，只给用户看人话。 */
function cleanError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  return raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '')
    .replace(/^KB_[A-Z]+:/, '')
}

export default function KnowledgePanel() {
  const { docs, loading, activeDocId, chunks, load, importFile, remove, openDoc, closeDoc } =
    useKnowledgeStore()
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void load()
  }, [load])

  const ingest = async (files: File[]) => {
    if (files.length === 0) return
    setMsg('')
    setErr('')
    setBusy(true)
    const ok: string[] = []
    const bad: string[] = []
    for (const f of files) {
      try {
        const doc = await importFile(f)
        ok.push(`${doc.fileName}（${doc.chunkCount} 段）`)
      } catch (e) {
        bad.push(`${f.name}：${cleanError(e)}`)
      }
    }
    setBusy(false)
    if (ok.length > 0) setMsg(`已导入：${ok.join('、')}`)
    if (bad.length > 0) setErr(bad.join('；'))
  }

  const handleDelete = async (id: string, name: string) => {
    if (!window.confirm(`删除《${name}》及其全部切片？删除后不可恢复。`)) return
    setErr('')
    setMsg('')
    try {
      await remove(id)
      setMsg(`已删除《${name}》`)
    } catch (e) {
      setErr(cleanError(e))
    }
  }

  return (
    <div className="project-page">
      <section className="panel">
        <h2>知识库（{docs.length} 份）</h2>
        <div className="kb-tip">
          把 txt / md / pdf / docx 文件拖进来或点下面选择。系统按段切成小片存本地，重建索引不需要联网。
        </div>

        <div
          className={`kb-drop${dragging ? ' dragging' : ''}`}
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            void ingest(Array.from(e.dataTransfer.files))
          }}
        >
          {busy ? '正在解析入库…' : '拖文件到这里，或点击选择（txt / md / pdf / docx）'}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".txt,.md,.markdown,.log,.csv,.json,.pdf,.docx"
          multiple
          hidden
          onChange={(e) => {
            void ingest(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />

        {msg && <div className="kb-msg">{msg}</div>}
        {err && <div className="kb-err">{err}</div>}

        {loading && docs.length === 0 && <div className="empty">正在读取…</div>}

        {!loading && docs.length === 0 && (
          <div className="empty">还没有文档。先拖一份 txt / md / pdf / docx 进来试试。</div>
        )}

        {docs.length > 0 && (
          <div className="kb-list">
            {docs.map((d) => (
              <div key={d.id} className="kb-item">
                <div className="kb-item-main">
                  <div className="kb-item-title">{d.title}</div>
                  <div className="project-meta">
                    {d.fileName} · {d.charCount} 字 · {d.chunkCount} 段 ·{' '}
                    {new Date(d.createdAt).toLocaleString('zh-CN')}
                  </div>
                </div>
                <div className="kb-item-actions">
                  <button
                    className="btn btn-ghost"
                    type="button"
                    onClick={() => (activeDocId === d.id ? closeDoc() : void openDoc(d.id))}
                  >
                    {activeDocId === d.id ? '收起切片' : '看切片'}
                  </button>
                  <button
                    className="btn btn-ghost"
                    type="button"
                    onClick={() => void handleDelete(d.id, d.title)}
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {activeDocId && (
        <section className="panel">
          <h2>切片预览（{chunks.length} 段）</h2>
          {chunks.map((c) => (
            <div key={c.id} className="kb-chunk">
              <div className="kb-chunk-no">#{c.index + 1}</div>
              <div className="kb-chunk-text">{c.text}</div>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}