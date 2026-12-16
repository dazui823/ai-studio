import { useEffect, useMemo, useRef, useState } from 'react'
import type { SupplierOption } from '../../main/services/bill-supplier.service'

/**
 * 供货商选择器
 *
 * 单据页这格子原来就是个白纸输入框，名字全靠手打。同一家打成「彦刚」「彦钢」，
 * 钱就记到两个人头上，欠款永远对不平。这里把历史上出现过的名字拉出来当候选，
 * 顺手带上还欠多少、最近哪天进的，选的时候心里有数。
 *
 * 但没打算锁死：输个新名字照样能用，新供货商第一次进货不用先去别处建档。
 */

interface Props {
  value: string
  onChange: (v: string) => void
  placeholder?: string
}

function money(n: number): string {
  const s = Math.abs(n).toFixed(2)
  const [int, dec] = s.split('.')
  return `${n < 0 ? '-' : ''}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${dec}`
}

export function SupplierPicker({ value, onChange, placeholder }: Props): React.ReactElement {
  const [all, setAll] = useState<SupplierOption[]>([])
  const [open, setOpen] = useState(false)
  const [idx, setIdx] = useState(0)
  /** 这次打开期间，用户是不是自己动手改过字。没改过就显示全部，别拿识别出来的长名字去过滤 */
  const [typing, setTyping] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.billApi
      .supplierOptions()
      .then(setAll)
      .catch(() => setAll([]))
  }, [])

  const q = value.trim().toLowerCase()
  const list = useMemo(() => {
    if (!typing || !q) return all
    // 双向包含：输「邢台食厨商贸销货单」能匹配到「食厨」，输「食厨」也能匹配到全名
    return all.filter((s) => {
      const n = s.name.toLowerCase()
      return n.includes(q) || q.includes(n)
    })
  }, [all, q, typing])

  // 点到外面就收起来
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent): void => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  // 键盘上下走的那个选项要跟着滚，不然选到看不见的地方
  useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-i="${idx}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [idx, open])

  const pick = (name: string): void => {
    onChange(name)
    setTyping(false)
    setOpen(false)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    // 中文输入法敲字时的回车是"上屏"，不是"选中"
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setIdx((i) => (list.length === 0 ? 0 : Math.min(i + 1, list.length - 1)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setIdx((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      if (open && list[idx]) {
        e.preventDefault()
        pick(list[idx].name)
      }
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  const total = all.length

  return (
    <div className="sup-pick" ref={boxRef}>
      <input
        className="qt-search"
        placeholder={placeholder ?? '单据最上面那个店名'}
        value={value}
        onChange={(e) => {
          setTyping(true)
          onChange(e.target.value)
          setOpen(true)
          setIdx(0)
        }}
        onFocus={() => {
          setTyping(false)
          setOpen(true)
        }}
        // 焦点已经在这格时 onFocus 不会再触发，补一个 onClick，点一下一定打开
        onClick={() => {
          setTyping(false)
          setOpen(true)
        }}
        onKeyDown={onKeyDown}
      />
      <button
        type="button"
        className="sup-pick-btn"
        title={total ? `已经记过 ${total} 家，点开挑` : '还没记过供货商'}
        // 别让按钮抢走输入框的焦点
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setTyping(false)
          setOpen(true)
        }}
      >
        ▾
      </button>

      {open ? (
        <div className="sup-pick-list" ref={listRef}>
          {list.length > 0 ? (
            list.map((s, i) => (
              <div
                key={s.name}
                data-i={i}
                className={`sup-pick-item${i === idx ? ' on' : ''}`}
                onMouseEnter={() => setIdx(i)}
                // 用 mousedown 抢在失焦前面，不然点下去先关列表就选不中了
                onMouseDown={(e) => {
                  e.preventDefault()
                  pick(s.name)
                }}
              >
                <span className="sup-pick-name">{s.name}</span>
                <span className="sup-pick-meta">
                  {s.lastDate ? <span className="sup-pick-date">{s.lastDate.slice(5)}</span> : null}
                  {s.payable !== 0 ? (
                    <span className={`sup-pick-money${s.payable > 0 ? '' : ' neg'}`}>
                      欠 {money(s.payable)}
                    </span>
                  ) : null}
                </span>
              </div>
            ))
          ) : (
            <div className="sup-pick-empty">
              {typing && q ? `没有「${value.trim()}」这家，就按这个新名字记` : '还没记过供货商'}
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}