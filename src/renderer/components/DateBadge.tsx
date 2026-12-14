import { useEffect, useMemo, useRef, useState } from 'react'

/** 系统自带的中历（农历）格式化，不用自己维护农历表 */
const LUNAR = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { dateStyle: 'long' })
const WEEK = new Intl.DateTimeFormat('zh-CN', { weekday: 'short' })
const WEEK_LONG = ['日', '一', '二', '三', '四', '五', '六']

function lunarParts(d: Date): { month: string; day: string } {
  try {
    const parts = LUNAR.formatToParts(d)
    return {
      month: parts.find((p) => p.type === 'month')?.value ?? '',
      day: parts.find((p) => p.type === 'day')?.value ?? ''
    }
  } catch {
    return { month: '', day: '' }
  }
}

/** 格子里那行小字：初一显示月份，其余显示日 */
function lunarShort(d: Date): string {
  const { month, day } = lunarParts(d)
  if (!day) return ''
  return day === '初一' ? month : day
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

export default function DateBadge() {
  const [now, setNow] = useState(() => new Date())
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState(() => {
    const d = new Date()
    return { y: d.getFullYear(), m: d.getMonth() }
  })
  const wrapRef = useRef<HTMLDivElement>(null)

  // 跨零点自动换日子
  useEffect(() => {
    const timer = window.setInterval(() => {
      const d = new Date()
      setNow((prev) => (sameDay(prev, d) && prev.getHours() === d.getHours() ? prev : d))
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!open) return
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
  }, [open])

  const solar = `${now.getMonth() + 1}月${now.getDate()}日`
  const week = WEEK.format(now)
  const lunar = (() => {
    const { month, day } = lunarParts(now)
    return month && day ? `${month}${day}` : ''
  })()

  /** 当月网格：从周日排到周六，前后补够整行 */
  const grid = useMemo(() => {
    const first = new Date(cursor.y, cursor.m, 1)
    const startWeek = first.getDay()
    const days = new Date(cursor.y, cursor.m + 1, 0).getDate()
    const rows = Math.ceil((startWeek + days) / 7)
    const cells: Date[] = []
    for (let i = 0; i < rows * 7; i += 1) {
      cells.push(new Date(cursor.y, cursor.m, 1 - startWeek + i))
    }
    return { cells, rows }
  }, [cursor])

  const shift = (delta: number): void => {
    const d = new Date(cursor.y, cursor.m + delta, 1)
    setCursor({ y: d.getFullYear(), m: d.getMonth() })
  }

  const backToday = (): void => {
    const d = new Date()
    setCursor({ y: d.getFullYear(), m: d.getMonth() })
  }

  return (
    <div className="date-badge" ref={wrapRef}>
      <button
        className={`date-chip${open ? ' active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="看月历"
      >
        <span className="date-solar">{solar}</span>
        <span className="date-week">{week}</span>
        {lunar && <span className="date-lunar">农历{lunar}</span>}
      </button>

      {open && (
        <div className="date-pop">
          <div className="date-pop-head">
            <button className="date-nav" onClick={() => shift(-1)} title="上个月">
              ‹
            </button>
            <span className="date-pop-title">
              {cursor.y} 年 {cursor.m + 1} 月
            </span>
            <button className="date-nav" onClick={() => shift(1)} title="下个月">
              ›
            </button>
            <button className="date-today-btn" onClick={backToday}>
              今天
            </button>
          </div>

          <div className="date-pop-week">
            {WEEK_LONG.map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>

          <div className="date-pop-grid">
            {grid.cells.map((d) => {
              const outside = d.getMonth() !== cursor.m
              const isToday = sameDay(d, new Date())
              return (
                <div
                  key={d.getTime()}
                  className={`date-cell${outside ? ' outside' : ''}${isToday ? ' today' : ''}`}
                >
                  <span className="date-cell-d">{d.getDate()}</span>
                  <span className="date-cell-l">{lunarShort(d)}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}