import { useEffect, useMemo, useRef, useState } from 'react'
import type { ViewKey } from '../store/ui.store'
import { useUiStore } from '../store/ui.store'
import type { DashboardAlert } from '../../main/services/ledger.service'

interface PagesProps {
  /** 全部可跳转的页面名（侧栏 12 项 + 上侧 7 项） */
  pages: ViewKey[]
}

/** 顶栏：页面搜索 + 提醒铃铛 */
export function TopSearch({ pages }: PagesProps) {
  const setView = useUiStore((s) => s.setView)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [bellOpen, setBellOpen] = useState(false)
  const [alerts, setAlerts] = useState<DashboardAlert[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)

  const loadAlerts = () => {
    void window.ledgerApi
      .dashboard()
      .then((d) => setAlerts(d.alerts))
      .catch(() => setAlerts([]))
  }

  useEffect(() => {
    loadAlerts()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        inputRef.current?.focus()
        setOpen(true)
      }
      if (e.key === 'Escape') {
        setOpen(false)
        setBellOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false)
        setBellOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [])

  const hits = useMemo(() => {
    const k = q.trim().toLowerCase()
    if (!k) return []
    return pages.filter((p) => p.toLowerCase().includes(k)).slice(0, 8)
  }, [q, pages])

  const go = (p: ViewKey) => {
    setView(p)
    setQ('')
    setOpen(false)
    inputRef.current?.blur()
  }

  const hasDanger = alerts.some((a) => a.level === 'danger')

  return (
    <div className="top-tools" ref={boxRef}>
      <div className="top-search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="11" cy="11" r="7" />
          <path d="M16.5 16.5L21 21" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          value={q}
          placeholder="搜页面"
          onChange={(e) => {
            setQ(e.target.value)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hits[0]) go(hits[0])
          }}
        />
        <kbd className="top-kbd">Ctrl K</kbd>
        {open && q.trim() !== '' && (
          <div className="top-pop search-list">
            {hits.length === 0 ? (
              <div className="top-none">没有这个页面</div>
            ) : (
              hits.map((h) => (
                <button key={h} className="top-row" onClick={() => go(h)}>
                  {h}
                </button>
              ))
            )}
          </div>
        )}
      </div>

      <div className="top-bell-wrap">
        <button
          className="top-icon-btn"
          onClick={() => {
            if (!bellOpen) loadAlerts()
            setBellOpen((v) => !v)
          }}
          title="提醒"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <path d="M18 8a6 6 0 1 0-12 0c0 6-2 7-2 7h16s-2-1-2-7" strokeLinejoin="round" />
            <path d="M13.7 20a2 2 0 0 1-3.4 0" strokeLinecap="round" />
          </svg>
          {alerts.length > 0 && <i className={`top-dot${hasDanger ? ' danger' : ''}`} />}
        </button>
        {bellOpen && (
          <div className="top-pop bell-panel">
            <div className="top-pop-head">
              提醒
              {alerts.length > 0 && <span className="top-pop-count">{alerts.length}</span>}
            </div>
            {alerts.length === 0 ? (
              <div className="top-none">暂时没有要提醒的事</div>
            ) : (
              alerts.map((a, i) => (
                <div key={i} className={`top-alert ${a.level}`}>
                  <strong>{a.title}</strong>
                  <p>{a.detail}</p>
                </div>
              ))
            )}
            <button
              className="top-pop-foot"
              onClick={() => {
                setView('工作台')
                setBellOpen(false)
              }}
            >
              去工作台看
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/** 顶栏最右：头像 + 版本信息 */
export function TopAvatar() {
  const [open, setOpen] = useState(false)
  const [version, setVersion] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.appApi
      .version()
      .then((v) => setVersion(v))
      .catch(() => setVersion(''))
  }, [])

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  return (
    <div className="top-me" ref={wrapRef}>
      <button className="top-avatar" onClick={() => setOpen((v) => !v)} title="嘴哥">
        嘴
      </button>
      {open && (
        <div className="top-pop me-panel">
          <div className="top-me-title">承煜亿嘉酒店智能体工作台</div>
          <div className="top-me-row">
            版本 <b>{version || '—'}</b>
          </div>
          <div className="top-me-row">
            账本数据 <b>存这台电脑</b>
          </div>
          <div className="top-me-note">数据不上传，备份在 db-backup 目录</div>
        </div>
      )}
    </div>
  )
}