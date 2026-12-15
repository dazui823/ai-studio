import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { DishItem } from '../../main/services/dish.service'
import type { QuoteRecord } from '../../main/services/quote.service'
import type { DishCost, MarginLevel } from '../../main/services/dish.calc'
import {
  CATEGORY_RULES,
  DISH_CATEGORIES,
  calcDish,
  latestPriceMap,
  marginLevel,
  priceKey,
  ruleOf
} from '../../main/services/dish.calc'
import { pyOf } from './ingredient-pinyin'

function money(n: number): string {
  return n.toFixed(2)
}

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`
}

function levelClass(level: MarginLevel): string {
  return `ds-rate ds-rate-${level}`
}

/** 换分类时，只有还停在旧默认值上的金额才跟着换，手改过的保留 */
function bump(val: string, oldDef: number, newDef: number): string {
  const n = Number(val)
  if (val === '' || !Number.isFinite(n) || Math.abs(n - oldDef) < 0.005) return String(newDef)
  return val
}

interface DraftLine {
  /** 下拉里选中的 "品名|单位" */
  key: string
  qty: string
}

interface Draft {
  id?: string
  name: string
  category: string
  price: string
  aux: string
  seasoning: string
  fuel: string
  lines: DraftLine[]
}

function blankDraft(): Draft {
  const rule = ruleOf('热菜')
  return {
    name: '',
    category: '热菜',
    price: '',
    aux: String(rule.aux),
    seasoning: String(rule.seasoning),
    fuel: String(rule.fuel),
    lines: [{ key: '', qty: '' }]
  }
}

/** 一条可选的原料：key 是「品名|单位」，跟 quote 的 priceKey 一致 */
interface IngredientOption {
  key: string
  name: string
  unit: string
  price: number
  sup: string
  date: string
  /** 品名首字母，打 pg 能搜到排骨 */
  py: string
}

const PICK_LIMIT = 60

/**
 * 两种搜法：
 * - 打汉字，「排」→ 排骨、羊排（开头命中排前面）
 * - 打字母，「pg」→ 排骨（首字母连着打，不管中间有没有符号）
 */
function filterOptions(list: IngredientOption[], q: string): IngredientOption[] {
  const k = q.trim()
  if (!k) return list
  const latin = /^[a-z]{1,6}$/i.test(k)
  const low = k.toLowerCase()
  const head: IngredientOption[] = []
  const mid: IngredientOption[] = []
  for (const o of list) {
    if (latin) {
      if (o.py.startsWith(low)) head.push(o)
      else if (o.py.includes(low)) mid.push(o)
    } else {
      if (o.name.startsWith(k)) head.push(o)
      else if (o.name.includes(k)) mid.push(o)
    }
  }
  return head.concat(mid)
}

/**
 * 能打字的原料选择器。
 * 原来的原生 <select> 塞了 231 个 option，滚轮翻半天找不到「孜然」。
 */
function IngredientPicker({
  options,
  value,
  onPick,
  autoFocus
}: {
  options: IngredientOption[]
  value: string
  onPick: (key: string) => void
  autoFocus?: boolean
}) {
  const picked = options.find((o) => o.key === value)
  const [q, setQ] = useState('')
  // 浮层里一打开就把候选摆出来，别等聚焦事件——挂载时 focus() 有时抢不到，框里空着更懵
  const [open, setOpen] = useState(!!autoFocus)
  const [active, setActive] = useState(0)
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const list = useMemo(() => filterOptions(options, q), [options, q])
  const shown = list.slice(0, PICK_LIMIT)

  // 点别处就收起来，别赖在屏幕上
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocus])

  const choose = (o: IngredientOption): void => {
    onPick(o.key)
    setOpen(false)
    setQ('')
    inputRef.current?.blur()
  }

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setActive((i) => Math.min(i + 1, shown.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      if (open && shown[active]) {
        e.preventDefault()
        choose(shown[active])
      }
    } else if (e.key === 'Escape') {
      setOpen(false)
      setQ('')
    }
  }

  return (
    <div className="ds-pick" ref={boxRef}>
      <input
        ref={inputRef}
        className="ds-pick-in"
        value={open ? q : picked ? picked.name : ''}
        placeholder={
          picked
            ? `${picked.name}（${picked.unit}）· ${money(picked.price)}`
            : '搜食材：打汉字「排骨」，或拼音首字母 pg'
        }
        onFocus={() => {
          setOpen(true)
          setQ('')
          setActive(0)
        }}
        onChange={(e) => {
          setQ(e.target.value)
          setOpen(true)
          setActive(0)
        }}
        onKeyDown={onKey}
      />
      {picked && !open && (
        <span className="ds-pick-tag">
          {picked.unit} · {money(picked.price)}
          {picked.sup ? ` · ${picked.sup}` : ''}
        </span>
      )}
      {open && (
        <div className="ds-pick-pop">
          {shown.length === 0 && (
            <div className="ds-pick-empty">
              没这个名。先去「食材报价表」记一笔，或者换个说法搜
            </div>
          )}
          {shown.map((o, i) => (
            <button
              key={o.key}
              type="button"
              className={`ds-pick-row${i === active ? ' ds-pick-on' : ''}${
                o.key === value ? ' ds-pick-cur' : ''
              }`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(o)}
              onMouseEnter={() => setActive(i)}
            >
              <b>{o.name}</b>
              <em>{o.unit || '—'}</em>
              <span>{money(o.price)}</span>
              <i>
                {o.sup} {o.date.slice(5)}
              </i>
            </button>
          ))}
          {list.length > PICK_LIMIT && (
            <div className="ds-pick-more">
              还有 {list.length - PICK_LIMIT} 条，再多打一个字缩小
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function RecipeBook() {
  const [dishes, setDishes] = useState<DishItem[]>([])
  const [quotes, setQuotes] = useState<QuoteRecord[]>([])
  const [pinned, setPinned] = useState<Record<string, string>>({})
  const [kw, setKw] = useState('')
  const [openId, setOpenId] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [impBusy, setImpBusy] = useState(false)
  const [impMsg, setImpMsg] = useState('')
  const [impErr, setImpErr] = useState('')
  /** 表格里就地加主料的小浮层：钉在哪个格、屏幕上什么位置 */
  const [quick, setQuick] = useState<{ id: string; x: number; y: number } | null>(null)
  const [quickKey, setQuickKey] = useState('')
  const [quickQty, setQuickQty] = useState('')
  const [quickBusy, setQuickBusy] = useState(false)
  const [quickErr, setQuickErr] = useState('')
  const quickBoxRef = useRef<HTMLDivElement>(null)
  const quickWrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.dishApi.get().then((d) => setDishes(d.items))
    void window.quoteApi.get().then((d) => {
      setQuotes(d.items)
      setPinned(d.pinned ?? {})
    })
  }, [])

  /** 从 Excel 导菜品：只认「菜名」，写库只碰 dish.json */
  const doImport = async (): Promise<void> => {
    setImpErr('')
    setImpMsg('')
    setImpBusy(true)
    try {
      const pv = await window.dishImportApi.preview()
      if (pv.canceled) return
      if (!pv.ok) {
        setImpErr(pv.error || '这张表读不出来')
        return
      }
      const tip = `认出的表是「${pv.sheet ?? '—'}」：${pv.total} 道菜${
        pv.lines ? `、${pv.lines} 条用料` : ''
      }。\n同名菜按新表覆盖，新菜直接新增。写进去？`
      if (!window.confirm(tip)) return
      const r = await window.dishImportApi.run(pv.file as string)
      if (!r.ok) {
        setImpErr(r.error || '导入没成功')
        return
      }
      setImpMsg(
        `导进 ${r.total} 道菜${r.lines ? `、${r.lines} 条用料` : ''}，库里同名的已经按新表更新。`
      )
      const d = await window.dishApi.get()
      setDishes(d.items)
    } catch (e) {
      setImpErr(e instanceof Error ? e.message : String(e))
    } finally {
      setImpBusy(false)
    }
  }

  const priceMap = useMemo(() => latestPriceMap(quotes, pinned), [quotes, pinned])

  const options = useMemo<IngredientOption[]>(() => {
    const seen = new Map<string, IngredientOption>()
    for (const q of quotes) {
      const k = priceKey(q.name, q.unit)
      if (seen.has(k)) continue
      const hit = priceMap.get(k)
      seen.set(k, {
        key: k,
        name: q.name,
        unit: q.unit || '',
        price: hit ? hit.price : q.price,
        sup: hit ? hit.supplier : '',
        date: hit ? hit.date : q.date,
        py: pyOf(q.name)
      })
    }
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh'))
  }, [quotes, priceMap])

  const costs = useMemo(() => {
    const m = new Map<string, DishCost>()
    for (const d of dishes) m.set(d.id, calcDish(d, priceMap))
    return m
  }, [dishes, priceMap])

  const shown = useMemo(() => {
    const k = kw.trim()
    const list = k ? dishes.filter((d) => d.name.includes(k) || d.category.includes(k)) : dishes
    return list.slice().sort((a, b) => {
      // 六类成本分类按固定顺序在前；收银机带来的其他分类（白酒专区、餐盒…）排在后面，自己聚成一堆
      const rank = (c: string): number => {
        const i = DISH_CATEGORIES.indexOf(c as never)
        return i < 0 ? DISH_CATEGORIES.length : i
      }
      const byCat = rank(a.category) - rank(b.category)
      if (byCat !== 0) return byCat
      const byCatName = a.category.localeCompare(b.category, 'zh')
      if (byCatName !== 0) return byCatName
      return a.name.localeCompare(b.name, 'zh')
    })
  }, [dishes, kw])

  const stats = useMemo(() => {
    let ok = 0
    let bad = 0
    let missing = 0
    let rateSum = 0
    let rateCount = 0
    let sellable = 0
    for (const d of dishes) {
      const c = costs.get(d.id)
      if (!c) continue
      // 售价 0 的是免费送的（切点洋葱、咸菜这类小料），毛利恒为负，不进达标统计
      if (!(d.price > 0)) continue
      sellable += 1
      if (c.missingCount === 0 && d.price > 0) rateSum += c.grossRate
      if (c.missingCount === 0 && d.price > 0) rateCount += 1
      if (c.missingCount > 0) {
        missing += c.missingCount
        continue
      }
      if (c.ok) ok += 1
      else bad += 1
    }
    return {
      count: dishes.length,
      sellable,
      ok,
      bad,
      missing,
      avgRate: rateCount > 0 ? rateSum / rateCount : 0
    }
  }, [dishes, costs])

  const openNew = (): void => {
    setError('')
    setDraft(blankDraft())
  }

  const openEdit = (d: DishItem): void => {
    setError('')
    setDraft({
      id: d.id,
      name: d.name,
      category: d.category,
      price: String(d.price),
      aux: String(d.auxCost),
      seasoning: String(d.seasoningCost),
      fuel: String(d.fuelCost),
      lines: d.lines.length ? d.lines.map((l) => ({ key: priceKey(l.product, l.unit), qty: String(l.qty) })) : [{ key: '', qty: '' }]
    })
  }

  const changeCategory = (next: string): void => {
    setDraft((prev) => {
      if (!prev) return prev
      const oldRule = ruleOf(prev.category)
      const newRule = ruleOf(next)
      return {
        ...prev,
        category: next,
        aux: bump(prev.aux, oldRule.aux, newRule.aux),
        seasoning: bump(prev.seasoning, oldRule.seasoning, newRule.seasoning),
        fuel: bump(prev.fuel, oldRule.fuel, newRule.fuel)
      }
    })
  }

  const setLine = (i: number, patch: Partial<DraftLine>): void => {
    setDraft((prev) => {
      if (!prev) return prev
      const lines = prev.lines.slice()
      lines[i] = { ...lines[i], ...patch }
      return { ...prev, lines }
    })
  }

  const addLine = (): void => {
    setDraft((prev) => (prev ? { ...prev, lines: [...prev.lines, { key: '', qty: '' }] } : prev))
  }

  const dropLine = (i: number): void => {
    setDraft((prev) => {
      if (!prev) return prev
      const lines = prev.lines.filter((_, idx) => idx !== i)
      return { ...prev, lines: lines.length ? lines : [{ key: '', qty: '' }] }
    })
  }

  /** 弹窗里实时算，改一个数马上看见成本怎么变 */
  const draftCost = useMemo<DishCost | null>(() => {
    if (!draft) return null
    const lines = draft.lines
      .filter((l) => l.key && Number(l.qty) > 0)
      .map((l) => {
        const [product, unit] = l.key.split('|')
        return { product, unit, qty: Number(l.qty) }
      })
    if (lines.length === 0) return null
    return calcDish(
      {
        price: Number(draft.price) || 0,
        category: draft.category,
        auxCost: Number(draft.aux) || 0,
        seasoningCost: Number(draft.seasoning) || 0,
        fuelCost: Number(draft.fuel) || 0,
        lines
      },
      priceMap
    )
  }, [draft, priceMap])

  const save = async (): Promise<void> => {
    if (!draft) return
    setError('')
    const name = draft.name.trim()
    if (!name) {
      setError('菜名得填')
      return
    }
    const price = Number(draft.price)
    if (!Number.isFinite(price) || price < 0) {
      setError('售价填个正数')
      return
    }
    const lines = draft.lines
      .filter((l) => l.key && Number(l.qty) > 0)
      .map((l) => {
        const [product, unit] = l.key.split('|')
        return { product, unit, qty: Number(l.qty) }
      })
    if (lines.length === 0) {
      setError('至少填一样主料和用量，不然成本算不出来')
      return
    }

    setBusy(true)
    try {
      const next = await window.dishApi.save({
        id: draft.id,
        name,
        category: draft.category,
        price,
        auxCost: Number(draft.aux) || 0,
        seasoningCost: Number(draft.seasoning) || 0,
        fuelCost: Number(draft.fuel) || 0,
        lines
      })
      setDishes(next.items)
      setDraft(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (d: DishItem): Promise<void> => {
    if (!window.confirm(`删掉「${d.name}」这道菜？`)) return
    const next = await window.dishApi.remove(d.id)
    setDishes(next.items)
    if (openId === d.id) setOpenId('')
  }

  const cellMoney = (n: number): string => money(n)

  /** 按「＋」按钮的位置算出浮层该钉在哪；下面放不下就翻到格子上面 */
  const pinQuick = (el: HTMLElement): { x: number; y: number } | null => {
    const r = el.getBoundingClientRect()
    if (r.bottom < 0 || r.top > window.innerHeight) return null
    const w = 340
    const estH = 360
    const x = Math.max(12, Math.min(r.left, window.innerWidth - w - 16))
    const below = r.bottom + 6
    const y =
      below + estH > window.innerHeight && r.top - estH > 0
        ? Math.max(8, r.top - estH - 6)
        : below
    return { x, y }
  }

  /** 表格里点「＋」：浮层贴着那个格子弹出来 */
  const openQuick = (e: React.MouseEvent<HTMLElement>, id: string): void => {
    e.stopPropagation()
    const p = pinQuick(e.currentTarget as HTMLElement)
    if (!p) return
    setQuick({ id, x: p.x, y: p.y })
    setQuickKey('')
    setQuickQty('')
    setQuickErr('')
  }

  // 页面滚的时候让浮层跟着格子上上下下；格子上出视口才收掉。
  // 浮层自己滚候选列表不算——之前一刀切收掉，列表一翻就没了。
  // 不用 rAF 节流：窗口不在前台时 rAF 会被浏览器挂起，位置就不跟了。
  useEffect(() => {
    if (!quick) return
    const track = (): void => {
      const el = document.querySelector(`[data-quick-id="${quick.id}"]`) as HTMLElement | null
      if (!el) {
        setQuick(null)
        return
      }
      const p = pinQuick(el)
      if (!p) {
        setQuick(null)
        return
      }
      setQuick((prev) =>
        prev && (prev.x !== p.x || prev.y !== p.y) ? { ...prev, x: p.x, y: p.y } : prev
      )
    }
    const onScroll = (e: Event): void => {
      if (e.target instanceof Node && quickBoxRef.current?.contains(e.target)) return
      track()
    }
    // scroll 不冒泡，光挂 window 收不到表格容器里的滚动，得连容器一起挂
    const wrap = quickWrapRef.current
    document.addEventListener('scroll', onScroll, true)
    wrap?.addEventListener('scroll', track)
    window.addEventListener('resize', track)
    return () => {
      document.removeEventListener('scroll', onScroll, true)
      wrap?.removeEventListener('scroll', track)
      window.removeEventListener('resize', track)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quick?.id])

  /** 就地存一条主料：同一品名同一单位已经有过的，改用量而不是再加一条，免得重复计成本 */
  const saveQuick = async (): Promise<void> => {
    if (!quick) return
    const d = dishes.find((x) => x.id === quick.id)
    if (!d) return
    if (!quickKey) {
      setQuickErr('先搜一样食材')
      return
    }
    const qty = Number(quickQty)
    if (!Number.isFinite(qty) || qty <= 0) {
      setQuickErr('用量填个正数')
      return
    }
    const [product, unit] = quickKey.split('|')
    const hit = d.lines.findIndex((l) => l.product === product && l.unit === unit)
    const lines =
      hit >= 0
        ? d.lines.map((l, i) => (i === hit ? { ...l, qty } : l))
        : [...d.lines, { product, unit, qty }]

    setQuickBusy(true)
    setQuickErr('')
    try {
      const next = await window.dishApi.save({
        id: d.id,
        name: d.name,
        category: d.category,
        price: d.price,
        auxCost: d.auxCost,
        seasoningCost: d.seasoningCost,
        fuelCost: d.fuelCost,
        lines
      })
      setDishes(next.items)
      setQuick(null)
    } catch (e) {
      setQuickErr(e instanceof Error ? e.message : String(e))
    } finally {
      setQuickBusy(false)
    }
  }

  return (
    <div className="ds-page">
      <div className="ent-head">
        <div>
          <h2>菜单 / 菜品库</h2>
          <p className="ent-sub">
            成本四项：主料按净料用量算，辅料、调料、燃料按品类粗算。达标线也按品类走。
          </p>
        </div>
        <div className="ent-actions">
          <input
            className="qt-search"
            placeholder="搜菜名或分类"
            value={kw}
            onChange={(e) => setKw(e.target.value)}
          />
          <button className="btn btn-primary" onClick={openNew}>
            ＋ 记一道菜
          </button>
        </div>
      </div>

      <div className="pur-stats">
        <div className="pur-stat">
          <span>菜品</span>
          <strong>{stats.count}</strong>
          <em>道</em>
        </div>
        <div className="pur-stat">
          <span>达标</span>
          <strong>
            {stats.ok}
            <i className="ds-of">/{stats.sellable}</i>
          </strong>
          <em>按品类目标毛利</em>
        </div>
        <div className={`pur-stat${stats.bad > 0 ? ' ds-stat-warn' : ''}`}>
          <span>毛利率不达标</span>
          <strong>{stats.bad}</strong>
          <em>道，低于本品类目标线</em>
        </div>
        <div className={`pur-stat${stats.missing > 0 ? ' ds-stat-warn' : ''}`}>
          <span>缺行情</span>
          <strong>{stats.missing}</strong>
          <em>项主料没报价</em>
        </div>
      </div>

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>菜品清单</h3>
          <span className="sl-sec-hint">主料按报价算，辅料／调料／燃料是品类粗算，点「明细」看每样怎么来的</span>
        </div>
        <div className="ent-table-wrap qt-wrap" ref={quickWrapRef}>
          <table className="ent-table qt-table ds-table">
            <colgroup>
              <col style={{ width: 66 }} />
              <col style={{ width: 126 }} />
              <col style={{ width: 68 }} />
              <col />
              <col style={{ width: 60 }} />
              <col style={{ width: 60 }} />
              <col style={{ width: 60 }} />
              <col style={{ width: 68 }} />
              <col style={{ width: 68 }} />
              <col style={{ width: 86 }} />
              <col style={{ width: 134 }} />
            </colgroup>
            <thead>
              <tr>
                <th>分类</th>
                <th>菜名</th>
                <th>售价</th>
                <th>主料</th>
                <th>辅料</th>
                <th>调料</th>
                <th>燃料</th>
                <th>成本</th>
                <th>毛利</th>
                <th>毛利率</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr>
                  <td colSpan={11} className="pur-empty">
                    还没有菜。点右上角「＋ 记一道菜」，或者换个词搜。
                  </td>
                </tr>
              )}
              {shown.map((d) => {
                const c = costs.get(d.id)
                const level = c ? marginLevel(c.grossRate, c.targetRate) : 'ok'
                const open = openId === d.id
                return (
                  <Fragment key={d.id}>
                    <tr>
                      <td>
                        <span className="ds-cat" data-cat={d.category}>{d.category}</span>
                      </td>
                      <td className="pur-name">{d.name}</td>
                      <td className="pur-num">{money(d.price)}</td>
                      <td className="ds-cell">
                        <div className="ds-mini">
                          {c &&
                            c.lines.length > 0 &&
                            c.lines.map((l, i) => (
                              <button
                                key={i}
                                className={`ds-mini-item${l.missing ? ' ds-mini-miss' : ''}`}
                                title={`${l.qty} ${l.unit} × ${l.unitPrice ?? '?'} = ${money(l.amount)}${
                                  l.supplier ? `（${l.supplier} ${l.date}）` : '（报价表里没有）'
                                }`}
                                onClick={() => setOpenId(open ? '' : d.id)}
                              >
                                {l.product} {l.qty}
                                {l.unit}
                              </button>
                            ))}
                          <button
                            className="ds-mini-add"
                            data-quick-id={d.id}
                            title="就在这加一样主料"
                            onClick={(e) => openQuick(e, d.id)}
                          >
                            ＋
                          </button>
                        </div>
                      </td>
                      <td className="pur-num">{c ? cellMoney(c.auxCost) : '—'}</td>
                      <td className="pur-num">{c ? cellMoney(c.seasoningCost) : '—'}</td>
                      <td className="pur-num">{c ? cellMoney(c.fuelCost) : '—'}</td>
                      <td className="pur-num">{c ? money(c.cost) : '—'}</td>
                      <td className={`pur-num${c && c.gross < 0 ? ' pur-owe' : ''}`}>
                        {c ? money(c.gross) : '—'}
                      </td>
                      <td>
                        {c && c.missingCount > 0 ? (
                          <span className="ds-rate ds-rate-thin" title="有主料没行情，成本算少了，毛利率不准">
                            算不准
                          </span>
                        ) : !(d.price > 0) ? (
                          <span className="ds-rate" style={{ color: 'var(--text-muted)' }} title="没有售价（免费送的小料或赠品），算不了毛利率">
                            —
                          </span>
                        ) : (
                          <span className={levelClass(level)} title={`目标 ${c ? pct(c.targetRate) : ''}`}>
                            {c ? pct(c.grossRate) : '—'}
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="qt-card-ops">
                          <button className="btn btn-ghost btn-xs" onClick={() => setOpenId(open ? '' : d.id)}>
                            {open ? '收起' : '明细'}
                          </button>
                          <button className="btn btn-ghost btn-xs" onClick={() => openEdit(d)}>
                            改
                          </button>
                          <button className="btn btn-ghost btn-xs" onClick={() => void remove(d)}>
                            删
                          </button>
                        </div>
                      </td>
                    </tr>
                    {open && c && (
                      <tr className="ds-detail-row">
                        <td colSpan={11}>
                          <div className="ds-detail">
                            <div className="ds-detail-grp">
                              <em className="ds-detail-kind">主料</em>
                              {c.lines.length === 0 && <span className="ds-none">没填</span>}
                              {c.lines.map((l, i) => (
                                <span key={i} className={`ds-chip${l.missing ? ' ds-chip-miss' : ''}`}>
                                  {l.product} {l.qty} {l.unit}
                                  {l.unitPrice !== null ? (
                                    <>
                                      {' '}
                                      × {money(l.unitPrice)} = <b>{money(l.amount)}</b>
                                      <i>
                                        {l.supplier} {l.date.slice(5)}
                                      </i>
                                    </>
                                  ) : (
                                    <i>报价表里没有</i>
                                  )}
                                </span>
                              ))}
                            </div>
                            <div className="ds-detail-grp">
                              <em className="ds-detail-kind">辅料</em>
                              <span className="ds-chip">
                                粗算 <b>{money(c.auxCost)}</b>
                              </span>
                            </div>
                            <div className="ds-detail-grp">
                              <em className="ds-detail-kind">调料</em>
                              <span className="ds-chip">
                                粗算 <b>{money(c.seasoningCost)}</b>
                              </span>
                            </div>
                            <div className="ds-detail-grp">
                              <em className="ds-detail-kind">燃料</em>
                              <span className="ds-chip">
                                粗算 <b>{money(c.fuelCost)}</b>
                              </span>
                            </div>
                            <div className="ds-detail-grp">
                              <em className="ds-detail-kind">合计</em>
                              <span className="ds-chip ds-chip-sum">
                                主 {money(c.materialCost)} ＋ 辅 {money(c.auxCost)} ＋ 调{' '}
                                {money(c.seasoningCost)} ＋ 燃 {money(c.fuelCost)} ＝{' '}
                                <b>{money(c.cost)}</b>
                              </span>
                              <span className="ds-chip">
                                售价 {money(d.price)} → 毛利 <b>{money(c.gross)}</b>（目标{' '}
                                {pct(c.targetRate)}）
                              </span>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      {quick && (
        <div className="ds-quick" ref={quickBoxRef} style={{ left: quick.x, top: quick.y }}>
          <div className="ds-quick-h">
            <b>{dishes.find((x) => x.id === quick.id)?.name ?? ''}</b>
            <button className="ds-x" onClick={() => setQuick(null)}>
              ×
            </button>
          </div>
          <IngredientPicker
            options={options}
            value={quickKey}
            onPick={(k) => setQuickKey(k)}
            autoFocus
          />
          <div className="ds-quick-f">
            <input
              className="ds-line-qty"
              type="number"
              min={0}
              step={0.01}
              placeholder="用量"
              value={quickQty}
              onChange={(e) => setQuickQty(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveQuick()
              }}
            />
            <span className="ds-line-unit">
              {quickKey ? quickKey.split('|')[1] || '—' : '单位'}
            </span>
            <button
              className="btn btn-primary btn-xs"
              onClick={() => void saveQuick()}
              disabled={quickBusy}
            >
              {quickBusy ? '存…' : '存'}
            </button>
          </div>
          {quickErr && <p className="qt-err">{quickErr}</p>}
        </div>
      )}

      {draft && (
        <div className="ds-mask" onClick={() => !busy && setDraft(null)}>
          <div className="ds-modal" onClick={(e) => e.stopPropagation()}>
            <div className="ds-modal-h">
              <h3>{draft.id ? '改这道菜' : '记一道菜'}</h3>
              <button className="ds-x" onClick={() => !busy && setDraft(null)}>
                ×
              </button>
            </div>

            <div className="ds-modal-b">
              <div className="ds-row">
                <label className="ds-field ds-field-wide">
                  <span>菜名</span>
                  <input
                    value={draft.name}
                    placeholder="红烧排骨"
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </label>
                <label className="ds-field">
                  <span>分类</span>
                  <select value={draft.category} onChange={(e) => changeCategory(e.target.value)}>
                    {DISH_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ds-field">
                  <span>售价（元）</span>
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={draft.price}
                    placeholder="58"
                    onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                  />
                </label>
              </div>

              <div className="ds-lines">
                <div className="ds-lines-h">
                  <span>主料</span>
                  <span className="ds-lines-hint">
                    单价自动取报价表最近一次，用量按报价单位填（0.8 = 八两，0.006 袋 = 3 两）
                  </span>
                </div>
                {draft.lines.map((l, i) => (
                  <div className="ds-line" key={i}>
                    <IngredientPicker
                      options={options}
                      value={l.key}
                      onPick={(k) => setLine(i, { key: k })}
                    />
                    <input
                      className="ds-line-qty"
                      type="number"
                      min={0}
                      step={0.01}
                      placeholder="用量"
                      value={l.qty}
                      onChange={(e) => setLine(i, { qty: e.target.value })}
                    />
                    <span className="ds-line-unit">{l.key ? l.key.split('|')[1] || '—' : '单位'}</span>
                    <button className="btn btn-ghost btn-xs" onClick={() => dropLine(i)}>
                      删
                    </button>
                  </div>
                ))}
                <button className="btn btn-ghost btn-xs ds-add" onClick={addLine}>
                  ＋ 再加一样主料
                </button>
                {options.length === 0 && (
                  <p className="ds-warn">报价表还是空的，先去「食材报价表」记几条，这里才选得出料。</p>
                )}
              </div>

              <div className="ds-row">
                <label className="ds-field">
                  <span>辅料（元）</span>
                  <input
                    type="number"
                    min={0}
                    step={0.1}
                    value={draft.aux}
                    onChange={(e) => setDraft({ ...draft, aux: e.target.value })}
                  />
                  <em className="ds-field-hint">该类默认 {ruleOf(draft.category).aux}</em>
                </label>
                <label className="ds-field">
                  <span>调料（元）</span>
                  <input
                    type="number"
                    min={0}
                    step={0.1}
                    value={draft.seasoning}
                    onChange={(e) => setDraft({ ...draft, seasoning: e.target.value })}
                  />
                  <em className="ds-field-hint">该类默认 {ruleOf(draft.category).seasoning}</em>
                </label>
                <label className="ds-field">
                  <span>燃料（元）</span>
                  <input
                    type="number"
                    min={0}
                    step={0.1}
                    value={draft.fuel}
                    onChange={(e) => setDraft({ ...draft, fuel: e.target.value })}
                  />
                  <em className="ds-field-hint">该类默认 {ruleOf(draft.category).fuel}</em>
                </label>
              </div>

              {draftCost && (
                <div className="ds-preview">
                  <span>主 {money(draftCost.materialCost)}</span>
                  <span>辅 {money(draftCost.auxCost)}</span>
                  <span>调 {money(draftCost.seasoningCost)}</span>
                  <span>燃 {money(draftCost.fuelCost)}</span>
                  <span>
                    成本 <b>{money(draftCost.cost)}</b>
                  </span>
                  <span>
                    毛利 <b>{money(draftCost.gross)}</b>
                  </span>
                  <span className={levelClass(marginLevel(draftCost.grossRate, draftCost.targetRate))}>
                    {pct(draftCost.grossRate)} / 目标 {pct(draftCost.targetRate)}
                  </span>
                  {draftCost.missingCount > 0 && (
                    <span className="ds-warn">有 {draftCost.missingCount} 样没行情，成本算少了</span>
                  )}
                </div>
              )}

              {error && <p className="qt-err">{error}</p>}
            </div>

            <div className="ds-modal-f">
              <button className="btn" onClick={() => setDraft(null)} disabled={busy}>
                取消
              </button>
              <button className="btn btn-primary" onClick={() => void save()} disabled={busy}>
                {busy ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="ent-sync">
        <div className="ent-sync-title">从表导入菜品（可选）</div>
        <div className="ent-open">
          <div className="ent-open-head">
            <strong>菜品表</strong>
            <span>
              第一行要有「菜名」，售价有就导；分类、辅料、调料、燃料、用料这些列可以先空着，以后补。
            </span>
          </div>
          <div className="ent-open-acts">
            <button className="btn" onClick={() => void doImport()} disabled={impBusy}>
              {impBusy ? '导…' : '← 选文件导入'}
            </button>
          </div>
        </div>
        {impMsg && <div className="ent-open-msg">{impMsg}</div>}
        {impErr && <div className="qt-err">{impErr}</div>}
      </div>
    </div>
  )
}