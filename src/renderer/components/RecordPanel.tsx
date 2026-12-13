import { useEffect, useRef, useState } from 'react'
import type { RecordItem, RecordSource } from '../../main/services/record.service'

function fmtDuration(ms: number): string {
  const total = Math.round(ms / 1000)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function fmtSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 带音轨时优先 opus，避免部分播放器没声音。 */
function pickMime(withAudio: boolean): string {
  const candidates = withAudio
    ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
  return candidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? ''
}

function cleanError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  return raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '')
    .replace(/^REC_[A-Z]+:/, '')
}

export default function RecordPanel() {
  const [sources, setSources] = useState<RecordSource[]>([])
  const [sourceId, setSourceId] = useState('')
  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [micId, setMicId] = useState('none')
  const [items, setItems] = useState<RecordItem[]>([])
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const micStreamRef = useRef<MediaStream | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const startedAtRef = useRef(0)
  const timerRef = useRef<number | null>(null)
  const hasAudioRef = useRef(false)
  /** 只在第一次拿到设备列表时自动选麦克风，之后尊重用户的手动选择。 */
  const autoMicRef = useRef(false)

  const refresh = async () => {
    setItems(await window.recordApi.list())
  }

  const refreshMics = async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      const inputs = devices.filter((d) => d.kind === 'audioinput')
      setMics(inputs)
      // 首次拿到设备时默认选第一个麦克风：默认「不录」很容易录出无声素材
      const first = inputs.find((d) => d.deviceId)
      if (!autoMicRef.current && first) {
        autoMicRef.current = true
        setMicId(first.deviceId)
      }
    } catch {
      // 拿不到设备列表就只保留“不录麦克风”
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        const list = await window.recordApi.sources()
        setSources(list)
        if (list.length > 0) setSourceId(list[0].id)
      } catch (e) {
        setErr(cleanError(e))
      }
      await refreshMics()
      try {
        await refresh()
      } catch (e) {
        setErr(cleanError(e))
      }
    })()
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current)
      streamRef.current?.getTracks().forEach((t) => t.stop())
      micStreamRef.current?.getTracks().forEach((t) => t.stop())
      void audioCtxRef.current?.close()
    }
  }, [])

  const releaseAudio = () => {
    micStreamRef.current?.getTracks().forEach((t) => t.stop())
    micStreamRef.current = null
    if (audioCtxRef.current) {
      void audioCtxRef.current.close()
      audioCtxRef.current = null
    }
  }

  const finish = async () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    releaseAudio()
    setRecording(false)

    const rec = recorderRef.current
    recorderRef.current = null
    const blob = new Blob(chunksRef.current, { type: rec?.mimeType || 'video/webm' })
    chunksRef.current = []
    if (blob.size === 0) {
      setErr('这次没录到内容，检查一下选的是不是空窗口')
      return
    }

    const durationMs = Date.now() - startedAtRef.current
    try {
      const item = await window.recordApi.save({
        data: new Uint8Array(await blob.arrayBuffer()),
        durationMs,
        mime: blob.type
      })
      setMsg(`已保存 ${item.file}（${fmtSize(item.size)}）`)
      await refresh()
    } catch (e) {
      setErr(cleanError(e))
    }
  }

  const start = async () => {
    setErr('')
    setMsg('')
    if (!sourceId) {
      setErr('先选一个屏幕或窗口')
      return
    }
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false
      })
      streamRef.current = display

      // 麦克风：单独取流，再用 AudioContext 混成一条音轨挂到录像上
      let audioTracks: MediaStreamTrack[] = []
      if (micId !== 'none') {
        try {
          const micStream = await navigator.mediaDevices.getUserMedia({
            audio: micId ? { deviceId: { exact: micId } } : true
          })
          micStreamRef.current = micStream
          const ctx = new AudioContext()
          audioCtxRef.current = ctx
          if (ctx.state === 'suspended') await ctx.resume()
          const dest = ctx.createMediaStreamDestination()
          ctx.createMediaStreamSource(micStream).connect(dest)
          audioTracks = dest.stream.getAudioTracks()
        } catch (e) {
          setErr(`麦克风打不开：${cleanError(e)}。这次先录无声画面。`)
          releaseAudio()
          audioTracks = []
        }
      }

      hasAudioRef.current = audioTracks.length > 0
      const mixed = new MediaStream([...display.getVideoTracks(), ...audioTracks])
      const mime = pickMime(hasAudioRef.current)
      const rec = new MediaRecorder(mixed, mime ? { mimeType: mime } : undefined)
      chunksRef.current = []
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      rec.onstop = () => {
        void finish()
      }
      // 用户在系统弹窗里点“停止共享”时同步收尾
      display.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (rec.state !== 'inactive') rec.stop()
      })

      rec.start(1000)
      recorderRef.current = rec
      startedAtRef.current = Date.now()
      setElapsed(0)
      setRecording(true)
      timerRef.current = window.setInterval(
        () => setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000)),
        500
      )
      // 授权后设备名才从空变成真名，刷一次列表
      void refreshMics()
    } catch (e) {
      setErr(cleanError(e))
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
      releaseAudio()
    }
  }

  const stop = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop()
    }
  }

  const handleRemove = async (item: RecordItem) => {
    if (!window.confirm(`删除这条录像（${item.file}）？文件会一起删掉。`)) return
    try {
      const rest = await window.recordApi.remove(item.id)
      setItems(rest)
      setMsg('已删除')
    } catch (e) {
      setErr(cleanError(e))
    }
  }

  return (
    <div className="project-page">
      <section className="panel">
        <h2>屏幕录制</h2>
        <div className="kb-tip">
          选屏幕或窗口，需要声音就把麦克风选上。录完自动存到本地 media/record/，直接在这里回放。
        </div>

        <div className="rec-bar">
          <select
            className="input rec-select"
            value={sourceId}
            onChange={(e) => setSourceId(e.target.value)}
            disabled={recording || sources.length === 0}
            title="录制画面来源"
          >
            {sources.length === 0 && <option value="">没有可录的屏幕</option>}
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>

          <select
            className="input rec-select"
            value={micId}
            onChange={(e) => setMicId(e.target.value)}
            disabled={recording}
            title="麦克风"
          >
            <option value="none">不录麦克风</option>
            {mics.map((m, i) => (
              <option key={m.deviceId || `mic-${i}`} value={m.deviceId}>
                {m.label || `麦克风 ${i + 1}`}
              </option>
            ))}
          </select>

          {recording ? (
            <button className="btn btn-danger" type="button" onClick={stop}>
              停止录制 · {fmtDuration(elapsed * 1000)}
            </button>
          ) : (
            <button className="btn" type="button" onClick={() => void start()}>
              开始录制
            </button>
          )}
        </div>

        {msg && <div className="kb-msg">{msg}</div>}
        {err && <div className="kb-err">{err}</div>}
      </section>

      <section className="panel">
        <h2>录制记录（{items.length}）</h2>
        {items.length === 0 && <div className="empty">还没有录像。录一条试试。</div>}
        {items.map((item) => (
          <div key={item.id} className="rec-item">
            <div className="rec-item-head">
              <div>
                <div className="kb-item-title">{item.file}</div>
                <div className="project-meta">
                  {fmtDuration(item.durationMs)} · {fmtSize(item.size)} ·{' '}
                  {new Date(item.createdAt).toLocaleString('zh-CN')}
                </div>
              </div>
              <div className="kb-item-actions">
                <button
                  className="btn btn-ghost"
                  type="button"
                  onClick={() => void window.recordApi.openInSystem(item.file)}
                >
                  用系统播放器打开
                </button>
                <button
                  className="btn btn-ghost"
                  type="button"
                  onClick={() => void handleRemove(item)}
                >
                  删除
                </button>
              </div>
            </div>
            <video
              className="rec-video"
              src={`media:///${item.file.replace(/\\/g, '/')}`}
              controls
              preload="metadata"
            />
          </div>
        ))}
      </section>
    </div>
  )
}