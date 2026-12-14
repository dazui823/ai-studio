import { useEffect, useRef, useState } from 'react'
import { THEMES, useThemeStore } from '../store/theme.store'

/** 顶栏右侧的主题切换器：一个按钮 + 下拉面板，点外面收起 */
export default function ThemeSwitcher() {
  const theme = useThemeStore((s) => s.theme)
  const setTheme = useThemeStore((s) => s.setTheme)
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onEsc)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onEsc)
    }
  }, [open])

  const current = THEMES.find((t) => t.key === theme) ?? THEMES[0]

  return (
    <div className="theme-switcher" ref={boxRef}>
      <button
        className={`theme-btn${open ? ' active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="换主题"
      >
        <span className="theme-btn-chips">
          <i style={{ background: current.swatch[0] }} />
          <i style={{ background: current.swatch[1] }} />
        </span>
        {current.name}
      </button>

      {open && (
        <div className="theme-panel">
          <div className="theme-panel-title">外观主题</div>
          {THEMES.map((t) => (
            <button
              key={t.key}
              className={`theme-row${t.key === theme ? ' active' : ''}`}
              onClick={() => {
                setTheme(t.key)
                setOpen(false)
              }}
            >
              <span className="theme-row-chips">
                <i style={{ background: t.swatch[0] }} />
                <i style={{ background: t.swatch[1] }} />
              </span>
              <span className="theme-row-text">
                <b>{t.name}</b>
                <em>{t.desc}</em>
              </span>
              {t.key === theme && <span className="theme-row-check">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}