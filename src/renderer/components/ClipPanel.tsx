import { useEffect, useRef, useState } from 'react'
import type { RecordItem } from '../../main/services/record.service'

function fmtTime(sec: number): string {
  const total = Math.max(0, Math.round(sec * 10) / 10)
  const m = Math.floor(total / 60)
  const s = total - m * 60
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`
}

function cleanError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  return raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '')
    .replace(/^(REC|FFMPEG|ASR|COVER|EXPORT)_[A-Z]+:/, '')
}

/**
 * 把帧图和标题画成竖版封面：画面铺满 + 底部黑渐变 + 白字大标题（最多三行）。
 * 预览和导出共用这套绘制，只是画布尺寸不同。
 */
function drawCover(canvas: HTMLCanvasElement, img: HTMLImageElement, title: string): void {
  const w = canvas.width
  const h = canvas.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight)
  const dw = img.naturalWidth * scale
  const dh = img.naturalHeight * scale
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)

  const g = ctx.createLinearGradient(0, h * 0.4, 0, h)
  g.addColorStop(0, 'rgba(0,0,0,0)')
  g.addColorStop(1, 'rgba(0,0,0,0.9)')
  ctx.fillStyle = g
  ctx.fillRect(0, h * 0.4, w, h * 0.6)

  const text = title.trim()
  if (!text) return

  const fontSize = Math.round(w * 0.082)
  ctx.font = `700 ${fontSize}px "Microsoft YaHei", "PingFang SC", sans-serif`
  ctx.textBaseline = 'bottom'
  ctx.fillStyle = '#ffffff'
  ctx.shadowColor = 'rgba(0,0,0,0.6)'
  ctx.shadowBlur = fontSize * 0.4
  ctx.shadowOffsetY = fontSize * 0.06

  const maxWidth = w * 0.86
  const lines: string[] = []
  let cur = ''
  for (const ch of text.replace(/\s+/g, ' ')) {
    if (cur && ctx.measureText(cur + ch).width > maxWidth) {
      lines.push(cur)
      cur = ch
    } else {
      cur += ch
    }
  }
  if (cur) lines.push(cur)

  const shown = lines.slice(0, 3)
  let y = h - Math.round(h * 0.09)
  for (let i = shown.length - 1; i >= 0; i--) {
    ctx.fillText(shown[i], w * 0.07, y)
    y -= fontSize * 1.35
  }
}

export default function ClipPanel() {
  const [items, setItems] = useState<RecordItem[]>([])
  const [activeId, setActiveId] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [duration, setDuration] = useState(0)
  const [start, setStart] = useState(0)
  const [end, setEnd] = useState(0)
  const [current, setCurrent] = useState(0)
  const [previewing, setPreviewing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [needFix, setNeedFix] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [subBusy, setSubBusy] = useState(false)
  const [coverSrc, setCoverSrc] = useState('')
  const [coverTitle, setCoverTitle] = useState('')
  const [coverBusy, setCoverBusy] = useState(false)
  const [vMode, setVMode] = useState<'blur' | 'pad' | 'crop'>('blur')
  const [vBusy, setVBusy] = useState(false)
  const [subtitle, setSubtitle] = useState<{
    srt: string
    text: string
    cueCount: number
    charCount: number
    durationSec: number
    audioBytes: number
  } | null>(null)

  const videoRef = useRef<HTMLVideoElement>(null)
  const coverCanvasRef = useRef<HTMLCanvasElement>(null)
  const coverImgRef = useRef<HTMLImageElement | null>(null)

  const refresh = async () => {
    const list = await window.recordApi.list()
    setItems(list)
    return list
  }

  useEffect(() => {
    void (async () => {
      try {
        const list = await refresh()
        if (list.length > 0) setActiveId(list[0].id)
      } catch (e) {
        setErr(cleanError(e))
      }
    })()
  }, [])

  const active = items.find((i) => i.id === activeId) ?? null

  // 换片子时用记录里的时长先兜住区间，不依赖媒体元数据是否加载成功
  useEffect(() => {
    const item = items.find((i) => i.id === activeId)
    const fallback = item ? item.durationMs / 1000 : 0
    setDuration(fallback)
    setStart(0)
    setEnd(fallback)
    setCurrent(0)
    setPreviewing(false)
    setNeedFix(false)
    setMsg('')
    setSubtitle(null)
    setCoverSrc('')
    setCoverTitle('')
  }, [activeId])

  // 帧图加载完成后再画一次，尺寸变化（预览/导出）各自调用
  useEffect(() => {
    if (!coverSrc) return
    const img = new Image()
    img.onload = () => {
      coverImgRef.current = img
      const c = coverCanvasRef.current
      if (c) drawCover(c, img, coverTitle)
    }
    img.src = coverSrc
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coverSrc])

  useEffect(() => {
    const c = coverCanvasRef.current
    const img = coverImgRef.current
    if (c && img) drawCover(c, img, coverTitle)
  }, [coverTitle])

  // 元数据真读得到以它为准，读不到就提示可修复
  const onLoaded = () => {
    const v = videoRef.current
    if (!v) return
    const d = v.duration
    if (Number.isFinite(d) && d > 0.1) {
      setDuration(d)
      setEnd(d)
      setNeedFix(false)
    } else {
      setNeedFix(true)
    }
  }

  const onTimeUpdate = () => {
    const v = videoRef.current
    if (!v) return
    setCurrent(v.currentTime)
    if (previewing && v.currentTime >= end) {
      v.pause()
      setPreviewing(false)
    }
  }

  const setStartHere = () => {
    const v = videoRef.current
    if (!v) return
    setStart(Math.min(v.currentTime, end - 0.2))
  }

  const setEndHere = () => {
    const v = videoRef.current
    if (!v) return
    setEnd(Math.max(v.currentTime, start + 0.2))
  }

  const previewClip = () => {
    const v = videoRef.current
    if (!v) return
    setErr('')
    const total = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : duration
    if (!total) {
      setErr('还没读到视频时长，先点「修复时长」')
      return
    }
    const from = Math.max(0, Math.min(start, total - 0.1))
    if (from !== start) setStart(from)
    setPreviewing(true)

    const play = () => {
      const p = v.play()
      if (p) {
        p.catch((e: unknown) => {
          setPreviewing(false)
          setErr(`播放失败：${cleanError(e)}`)
        })
      }
    }

    // 正在跳转时直接 play 会被打断，等 seeked 再播；已经在那就不用等
    if (Math.abs(v.currentTime - from) < 0.05) {
      play()
      return
    }
    v.pause()
    let done = false
    const onSeeked = () => {
      if (done) return
      done = true
      v.removeEventListener('seeked', onSeeked)
      play()
    }
    v.addEventListener('seeked', onSeeked)
    v.currentTime = from
    // 个别容器 seeked 不触发，兜底
    window.setTimeout(() => {
      if (!done) {
        done = true
        v.removeEventListener('seeked', onSeeked)
        play()
      }
    }, 500)
  }

  const fixDuration = async () => {
    if (!active) return
    setBusy(true)
    setErr('')
    setMsg('')
    try {
      await window.recordApi.fix(active.id)
      await refresh()
      setReloadKey((k) => k + 1)
      setNeedFix(false)
      setMsg('时长已补齐，进度条现在能拖了')
    } catch (e) {
      setErr(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  const doTrim = async () => {
    if (!active) return
    setBusy(true)
    setErr('')
    setMsg('')
    try {
      const item = await window.recordApi.trim({
        id: active.id,
        startSec: start,
        endSec: end
      })
      setMsg(`已导出 ${item.file}（${fmtTime(item.durationMs / 1000)}）`)
      await refresh()
    } catch (e) {
      setErr(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  const doVertical = async () => {
    if (!active || vBusy) return
    setVBusy(true)
    setErr('')
    setMsg('正在转码成竖屏，视频越长等得越久…')
    try {
      const saved = await window.exportApi.vertical(active.id, vMode)
      setMsg(saved ? `竖屏视频已导出：${saved}` : '')
    } catch (e) {
      setMsg('')
      setErr(cleanError(e))
    } finally {
      setVBusy(false)
    }
  }

  const grabCover = async () => {
    if (!active || coverBusy) return
    setCoverBusy(true)
    setErr('')
    try {
      const t = videoRef.current?.currentTime ?? 0
      const src = await window.coverApi.grab(active.id, t)
      setCoverSrc(src)
      setMsg(`已截取 ${fmtTime(t)} 这一帧`)
    } catch (e) {
      setErr(cleanError(e))
    } finally {
      setCoverBusy(false)
    }
  }

  const exportCover = async () => {
    const img = coverImgRef.current
    if (!img || !active) return
    try {
      const off = document.createElement('canvas')
      off.width = 1080
      off.height = 1920
      drawCover(off, img, coverTitle)
      const base = active.file.replace(/^record\//, '').replace(/\.[^.]+$/, '')
      const saved = await window.coverApi.save(off.toDataURL('image/png'), `${base}-cover.png`)
      if (saved) setMsg(`封面已保存：${saved}`)
    } catch (e) {
      setErr(cleanError(e))
    }
  }

  const doSubtitle = async () => {
    if (!active || subBusy) return
    setSubBusy(true)
    setErr('')
    setMsg('正在抽音频并上传识别，视频越长越慢…')
    try {
      const r = await window.subtitleApi.generate(active.id)
      setSubtitle(r)
      setMsg(`识别完成：${r.cueCount} 条字幕、${r.charCount} 字`)
    } catch (e) {
      setMsg('')
      setErr(cleanError(e))
    } finally {
      setSubBusy(false)
    }
  }

  const saveSubtitle = async () => {
    if (!active || !subtitle) return
    const base = active.file.replace(/^record\//, '').replace(/\.[^.]+$/, '')
    try {
      const saved = await window.subtitleApi.saveSrt(`${base}.srt`, subtitle.srt)
      if (saved) setMsg(`字幕已保存：${saved}`)
    } catch (e) {
      setErr(cleanError(e))
    }
  }

  // 勾选顺序就是拼接顺序
  const togglePick = (id: string) => {
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const doConcat = async () => {
    if (picked.length < 2) return
    setBusy(true)
    setErr('')
    setMsg('')
    try {
      const item = await window.recordApi.concat(picked)
      setMsg(`已拼成 ${item.file}（${fmtTime(item.durationMs / 1000)}）`)
      setPicked([])
      await refresh()
      setActiveId(item.id)
    } catch (e) {
      setErr(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="project-page">
      {items.length === 0 ? (
        <div className="empty">还没有录像。先去「录制」页录一段，再回来剪。</div>
      ) : (
        <div className="clip-layout">
          <section className="panel clip-list">
            <div className="clip-list-head">
              <h2>素材（{items.length}）</h2>
              <button
                className="btn btn-ghost"
                type="button"
                onClick={() => void doConcat()}
                disabled={picked.length < 2 || busy}
                title="勾选两段以上，按勾选顺序拼成一条"
              >
                拼接选中{picked.length > 0 ? `（${picked.length}）` : ''}
              </button>
            </div>
            {items.map((item) => (
              <div
                key={item.id}
                className={`clip-src${item.id === activeId ? ' active' : ''}`}
                onClick={() => setActiveId(item.id)}
              >
                <input
                  type="checkbox"
                  checked={picked.includes(item.id)}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => togglePick(item.id)}
                />
                <div className="clip-src-body">
                  <div className="kb-item-title">{item.file.replace(/^record\//, '')}</div>
                  <div className="project-meta">
                    {fmtTime(item.durationMs / 1000)} ·{' '}
                    {new Date(item.createdAt).toLocaleTimeString('zh-CN')}
                  </div>
                </div>
              </div>
            ))}
          </section>

          <section className="panel clip-stage">
            <h2>裁剪</h2>
            {!active ? (
              <div className="empty">左边选一条录像。</div>
            ) : (
              <>
                <video
                  key={`${active.id}-${reloadKey}`}
                  ref={videoRef}
                  className="rec-video"
                  src={`media:///${active.file.replace(/\\/g, '/')}`}
                  controls
                  preload="metadata"
                  onLoadedMetadata={onLoaded}
                  onTimeUpdate={onTimeUpdate}
                  onError={() => {
                    const code = videoRef.current?.error?.code ?? 0
                    setErr(`视频加载失败（错误码 ${code}）`)
                  }}
                />

                {needFix && (
                  <div className="clip-warn">
                    这个文件没写时长，进度条拖不动。
                    <button
                      className="btn btn-ghost"
                      type="button"
                      onClick={() => void fixDuration()}
                      disabled={busy}
                    >
                      修复时长
                    </button>
                  </div>
                )}

                <div className="clip-row">
                  <span className="clip-label">起点</span>
                  <input
                    type="range"
                    min={0}
                    max={duration || 0}
                    step={0.1}
                    value={start}
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      setStart(Math.min(v, end - 0.2))
                    }}
                  />
                  <span className="clip-val">{fmtTime(start)}</span>
                  <button className="btn btn-ghost" type="button" onClick={setStartHere}>
                    用当前
                  </button>
                </div>

                <div className="clip-row">
                  <span className="clip-label">终点</span>
                  <input
                    type="range"
                    min={0}
                    max={duration || 0}
                    step={0.1}
                    value={end}
                    onChange={(e) => {
                      const v = Number(e.target.value)
                      setEnd(Math.max(v, start + 0.2))
                    }}
                  />
                  <span className="clip-val">{fmtTime(end)}</span>
                  <button className="btn btn-ghost" type="button" onClick={setEndHere}>
                    用当前
                  </button>
                </div>

                <div className="clip-row clip-summary">
                  <span>
                    选中 {fmtTime(start)} → {fmtTime(end)}，共 {fmtTime(Math.max(0, end - start))}
                  </span>
                  <span className="clip-now">播放头 {fmtTime(current)}</span>
                </div>

                <div className="clip-actions">
                  <button className="btn btn-ghost" type="button" onClick={previewClip}>
                    预览这一段
                  </button>
                  <button className="btn" type="button" onClick={() => void doTrim()} disabled={busy}>
                    {busy ? '处理中…' : '导出为新片段'}
                  </button>
                  <button
                    className="btn btn-ghost"
                    type="button"
                    onClick={() => void doSubtitle()}
                    disabled={subBusy || busy}
                    title="把这段的口播转成 SRT 字幕"
                  >
                    {subBusy ? '识别中…' : '生成字幕'}
                  </button>
                </div>

                <div className="clip-vertical">
                  <span>竖屏导出</span>
                  <select
                    className="input"
                    value={vMode}
                    disabled={vBusy}
                    onChange={(e) => setVMode(e.target.value as 'crop' | 'pad')}
                  >
                    <option value="blur">模糊背景（推荐）</option>
                    <option value="pad">完整画面 · 上下黑边</option>
                    <option value="crop">满屏裁切（会切掉两侧）</option>
                  </select>
                  <button
                    className="btn btn-ghost"
                    type="button"
                    onClick={() => void doVertical()}
                    disabled={vBusy || busy}
                    title="转成 1080×1920 的 MP4"
                  >
                    {vBusy ? '转码中…' : '导出 1080×1920'}
                  </button>
                </div>

                {subtitle && (
                  <div className="clip-sub">
                    <div className="clip-sub-head">
                      <span>
                        {subtitle.cueCount} 条 · {subtitle.charCount} 字 · 音频{' '}
                        {(subtitle.durationSec / 60).toFixed(1)} 分钟
                      </span>
                      <button className="btn btn-ghost" type="button" onClick={() => void saveSubtitle()}>
                        导出 SRT
                      </button>
                    </div>
                    <pre className="clip-sub-preview">
                      {subtitle.srt.split('\n').slice(0, 18).join('\n')}
                    </pre>
                    <div className="project-meta">上面只显示前 6 条，完整字幕点「导出 SRT」</div>
                  </div>
                )}

                <div className="clip-cover">
                  <div className="clip-sub-head">
                    <span>封面（竖版 1080×1920）</span>
                    <button
                      className="btn btn-ghost"
                      type="button"
                      onClick={() => void grabCover()}
                      disabled={coverBusy || busy}
                      title="把播放头停到想要的那一帧，再点这里"
                    >
                      {coverBusy ? '截帧中…' : '用当前画面'}
                    </button>
                  </div>
                  {coverSrc ? (
                    <div className="clip-cover-body">
                      <canvas
                        ref={coverCanvasRef}
                        width={540}
                        height={960}
                        className="clip-cover-canvas"
                      />
                      <div className="clip-cover-side">
                        <input
                          className="input"
                          placeholder="封面标题，留空就只有画面"
                          value={coverTitle}
                          maxLength={40}
                          onChange={(e) => setCoverTitle(e.target.value)}
                        />
                        <div className="project-meta">最多三行，超出会被截掉</div>
                        <button className="btn" type="button" onClick={() => void exportCover()}>
                          导出封面 PNG
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="project-meta" style={{ marginTop: 6 }}>
                      把播放头拖到想要的那一帧，点「用当前画面」
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}
      {(msg || err) && (
        <div className="clip-msgbar">
          {msg && <span className="kb-msg">{msg}</span>}
          {err && <span className="kb-err">{err}</span>}
        </div>
      )}
    </div>
  )
}