import { useState, type ReactNode } from 'react'
import type { ViewKey } from '../store/ui.store'

/** 左侧导航项（顺序就是显示顺序） */
export const NAV: ViewKey[] = [
  '工作台',
  '录入',
  '账本',
  '供货商',
  '供货商档案',
  '消耗成本',
  '薪酬',
  '贷款',
  '菜单/菜品库',
  '套餐',
  '食材报价表',
  '单据识别',
  '库存报表',
  '销售看板'
]

const SVG = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const
}

/** 12 个线性图标，统一 24×24 视框、随文字颜色走 */
const ICONS: Record<string, ReactNode> = {
  工作台: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
    </svg>
  ),
  录入: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z" />
    </svg>
  ),
  账本: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
      <path d="M9 7h7" />
    </svg>
  ),
  供货商: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <rect x="1" y="4" width="14" height="12" rx="1.5" />
      <path d="M15 8h4l3 3v5h-7V8z" />
      <circle cx="5.5" cy="18.5" r="2" />
      <circle cx="18" cy="18.5" r="2" />
    </svg>
  ),
  供货商档案: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M17 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9.5" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  ),
  消耗成本: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
    </svg>
  ),
  薪酬: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4" />
      <path d="M3 5v14a2 2 0 0 0 2 2h16v-5" />
      <path d="M18 12a2 2 0 0 0 0 4h4v-4z" />
    </svg>
  ),
  贷款: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M3 21h18" />
      <path d="M4 10v8M9 10v8M15 10v8M20 10v8" />
      <path d="M3 10h18L12 4 3 10z" />
    </svg>
  ),
  '菜单/菜品库': (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M3 2v7a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2V2" />
      <path d="M6 2v20" />
      <path d="M20 15V2a4 4 0 0 0-4 4v6a2 2 0 0 0 2 2h2z" />
    </svg>
  ),
  套餐: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M3 11h18" />
      <path d="M5 11a7 7 0 0 1 14 0" />
      <path d="M2 15h20a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z" />
      <path d="M12 4v1.5" />
    </svg>
  ),
  食材报价表: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z" />
      <circle cx="7" cy="7" r="1.2" />
    </svg>
  ),
  单据识别: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M6 2h9l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h8" />
      <path d="M8 17h5" />
    </svg>
  ),
  库存报表: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
      <path d="M3.3 7L12 12l8.7-5" />
      <path d="M12 22V12" />
    </svg>
  ),
  销售看板: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M3 3v18h18" />
      <rect x="7" y="12" width="3" height="6" rx="0.6" />
      <rect x="12.5" y="8" width="3" height="10" rx="0.6" />
      <rect x="18" y="4" width="3" height="14" rx="0.6" />
    </svg>
  ),
  导入: (
    <svg viewBox="0 0 24 24" {...SVG}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <path d="M12 15V3" />
    </svg>
  )
}

interface Props {
  view: ViewKey
  onSelect: (v: ViewKey) => void
}

/** 左侧导航：默认 64px 只显示图标，点左上角展开成 200px 带文字 */
export default function SidebarNav({ view, onSelect }: Props) {
  const [expanded, setExpanded] = useState(true)

  return (
    <aside className={`sidebar${expanded ? '' : ' collapsed'}`}>
      <button
        className="sidebar-head"
        onClick={() => setExpanded((v) => !v)}
        title={expanded ? '收起导航' : '展开导航'}
      >
        <span className="brand-mark">AI</span>
        <span className="brand-name">
          承煜亿嘉酒店
          <br />
          智能体工作台
        </span>
        <span className="brand-arrow">{expanded ? '‹' : '›'}</span>
      </button>

      <nav className="nav">
        {NAV.map((item) => (
          <button
            key={item}
            className={`nav-item${item === view ? ' active' : ''}`}
            onClick={() => onSelect(item)}
            title={expanded ? undefined : item}
          >
            <span className="nav-icon">{ICONS[item]}</span>
            <span className="nav-label">{item}</span>
          </button>
        ))}
      </nav>
    </aside>
  )
}