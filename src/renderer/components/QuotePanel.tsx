import { useEffect, useMemo, useState } from 'react'
import type { QuoteRecord } from '../../main/services/quote.service'
import { QUOTE_CATEGORIES, guessQuoteCategory } from '../../main/services/quote.category'
import LedgerPanel from './LedgerPanel'

function todayStr(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function money(n: number): string {
  return n.toFixed(2)
}

/**
 * 整件 / 整箱报价折成最小单位。
 * 「100 元/件」+ 规格「20包/件」→ 5.00 元/包。
 * 规格没写清一箱几包就返回 null，不硬猜。
 */
function splitPack(
  price: number,
  unit: string,
  spec: string
): { unit: string; count: number; price: number } | null {
  const u = unit.trim()
  if (u !== '件' && u !== '箱') return null
  const m = spec.match(
    /(\d+(?:\.\d+)?)\s*(斤|公斤|kg|克|袋|包|瓶|盒|桶|罐|个|条|只|板|根|把|盘|捆|份)\s*[/／]\s*(?:件|箱)/
  )
  if (!m) return null
  const count = Number(m[1])
  if (!Number.isFinite(count) || count <= 1) return null
  return { unit: m[2], count, price: Number((price / count).toFixed(2)) }
}

/** 一行串拆出来的字段，没认出来的零碎塞 note */
interface ParsedLine {
  name: string
  supplier: string
  spec: string
  unit: string
  price: string
  note: string
  /** 一条都没认出来时提醒用 */
  hit: boolean
}

const PACK_UNITS = '件|箱|袋|桶|盒|提|板|捆|包'
const MIN_UNITS = '斤|公斤|kg|克|袋|包|瓶|盒|桶|罐|个|条|只|板|根|把|盘|捆|份|L|ml|提'

/**
 * 「40/50大虾  叶子  24斤/件  420元」→ 拆成五栏。
 * 老板一条一条敲太慢，干脆让他把这行原样贴进来。
 * 认不出就不猜，「40/50大虾」里的斜杠不能被当成包装。
 */
function parseLine(raw: string, suppliers: string[]): ParsedLine {
  const out: ParsedLine = {
    name: '',
    supplier: '',
    spec: '',
    unit: '',
    price: '',
    note: '',
    hit: false
  }
  const left: string[] = []
  for (const tk of raw.split(/[\s,，、;；\t]+/).filter(Boolean)) {
    // 420 / 420元 / ￥420
    const pm = tk.match(/^[¥￥]?(\d+(?:\.\d+)?)\s*元?$/)
    if (pm && !out.price) {
      out.price = pm[1]
      out.hit = true
      continue
    }
    // 24斤/件 → 规格 + 单位=件（后面 splitPack 会自动折成 17.50 元/斤）
    const sm = new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*(${MIN_UNITS})\\s*[/／]\\s*(${PACK_UNITS})$`, 'i')
    const m = tk.match(sm)
    if (m && !out.spec) {
      out.spec = tk
      out.unit = m[3]
      out.hit = true
      continue
    }
    // 25kg / 20L 这种光有容量的，也算规格
    if (!out.spec && /^\d+(?:\.\d+)?\s*(kg|L|ml|克)$/i.test(tk)) {
      out.spec = tk
      out.hit = true
      continue
    }
    // 单个单位字：斤 / 件 / 箱
    if (
      !out.unit &&
      new RegExp(`^(?:${MIN_UNITS}|${PACK_UNITS})$`, 'i').test(tk) &&
      !out.name
    ) {
      out.unit = tk
      out.hit = true
      continue
    }
    // 已知供货商
    if (!out.supplier && suppliers.includes(tk)) {
      out.supplier = tk
      out.hit = true
      continue
    }
    left.push(tk)
  }
  // 剩下的：第一个当品名（缩写也留着，别把人写的东西吃掉），其余进备注
  if (left.length) {
    out.name = left[0]
    out.hit = true
    if (left.length > 1) out.note = left.slice(1).join(' ')
  }
  return out
}

interface LatestRow {
  supplier: string
  price: number
  date: string
  /** 跟这家上一次报的比，涨了多少。第一次报价为 null */
  delta: number | null
  freight: boolean
  id: string
}

interface GroupRow {
  key: string
  name: string
  category: string
  unit: string
  spec: string
  /** 每家供货商的最新一条，按价格从低到高 */
  latest: LatestRow[]
  min: number
  max: number
  lastDate: string
  /** 最新那一次报价里最便宜的一家：看「现在什么价」，跟最低/最高（整段历史）不是一回事 */
  fresh: { supplier: string; price: number; count: number }
}

interface Draft {
  id?: string
  name: string
  category: string
  unit: string
  spec: string
  supplier: string
  price: string
  date: string
  freight: boolean
  note: string
  /** 整件价要不要折成最小单位再存。默认折 */
  packSplit: boolean
}

function blankDraft(): Draft {
  return {
    name: '',
    category: '',
    unit: '',
    spec: '',
    supplier: '',
    price: '',
    date: todayStr(),
    freight: false,
    note: '',
    packSplit: true
  }
}

/** 品类小标签，九类各一个色，扫一眼能分清哪堆是哪堆 */
function CatTag({ cat }: { cat: string }) {
  if (!cat) return <span className="qt-cat qt-cat-none">未分类</span>
  return (
    <span className="qt-cat" data-qcat={cat}>
      {cat}
    </span>
  )
}

export default function QuotePanel() {
  const [items, setItems] = useState<QuoteRecord[]>([])
  const [kw, setKw] = useState('')
  /** 品类筛选，空串＝全部 */
  const [cat, setCat] = useState('')
  /** 供货商筛选，空串＝全部 */
  const [sup, setSup] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  /** 弹窗顶上那行「40/50大虾 叶子 24斤/件 420」 */
  const [quick, setQuick] = useState('')
  const [quickMsg, setQuickMsg] = useState('')
  /** 打开弹窗时有没有从草稿里恢复东西，有就提示一句 */
  const [draftHint, setDraftHint] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** 品名|单位 → 固定从哪家进。取价先认这个，没钉才比价取最低 */
  const [pinned, setPinned] = useState<Record<string, string>>({})

  useEffect(() => {
    void window.quoteApi.get().then((d) => {
      setItems(d.items)
      setPinned(d.pinned ?? {})
    })
  }, [])

  /** 点供货商标签＝以后固定从他家买，再点一次取消 */
  const togglePin = async (name: string, unit: string, supplier: string): Promise<void> => {
    const key = `${name}|${unit}`
    const next = pinned[key] === supplier ? '' : supplier
    try {
      const d = await window.quoteApi.pin(name, unit, next)
      setItems(d.items)
      setPinned(d.pinned ?? {})
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /** 按「品名 + 单位」成组，每组里每个供货商只留最新一条，用来比价 */
  const groups = useMemo<GroupRow[]>(() => {
    const byKey = new Map<string, QuoteRecord[]>()
    for (const q of items) {
      // 单位不同就不能直接比：100 元/件 和 100 元/斤 是两码事。
      // 规格不再参与分组——整件价已经被折成最小单位了，规格只作展示，
      // 不然「20包/件」和「散装」永远凑不到一组，比价表等于白做。
      const k = `${q.name}|${q.unit}`
      const arr = byKey.get(k)
      if (arr) arr.push(q)
      else byKey.set(k, [q])
    }

    const rows: GroupRow[] = []
    for (const [key, list] of byKey) {
      const bySup = new Map<string, QuoteRecord[]>()
      for (const q of list) {
        const arr = bySup.get(q.supplier)
        if (arr) arr.push(q)
        else bySup.set(q.supplier, [q])
      }

      const latest: LatestRow[] = []
      for (const [supplier, arr] of bySup) {
        arr.sort((a, b) =>
          a.date === b.date ? a.updatedAt - b.updatedAt : a.date.localeCompare(b.date)
        )
        const last = arr[arr.length - 1]
        const prev = arr.length > 1 ? arr[arr.length - 2] : null
        latest.push({
          supplier,
          price: last.price,
          date: last.date,
          delta: prev ? Number((last.price - prev.price).toFixed(2)) : null,
          freight: last.freight,
          id: last.id
        })
      }
      latest.sort((a, b) => a.price - b.price)

      const prices = latest.map((x) => x.price)
      // 同品名改过品类的话，以最近录的那条为准
      const newest = list.reduce((a, b) =>
        a.date === b.date ? (a.updatedAt > b.updatedAt ? a : b) : a.date > b.date ? a : b
      )
      // 一组里可能并存「20包/件」「散装」几种规格，摊开展示，超过 3 种就写个总数
      const specSet = [...new Set(list.map((q) => q.spec).filter(Boolean))]
      const lastDate = latest.reduce((m, x) => (x.date > m ? x.date : m), '')
      // 最新那一天，每家只算一条（同一家当天记两笔只认后一笔），再挑最便宜的，代表「现在拿货价」
      const sameDay = latest.filter((x) => x.date === lastDate)
      const low = sameDay.reduce((a, b) => (b.price < a.price ? b : a), sameDay[0])
      rows.push({
        key,
        name: list[0].name,
        category: newest.category || guessQuoteCategory(newest.name),
        unit: list[0].unit,
        spec: specSet.length === 0 ? '' : specSet.length <= 3 ? specSet.join(' / ') : `${specSet[0]} 等 ${specSet.length} 种`,
        latest,
        min: Math.min(...prices),
        max: Math.max(...prices),
        lastDate,
        fresh: { supplier: low.supplier, price: low.price, count: sameDay.length }
      })
    }
    rows.sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    return rows
  }, [items])

  const shownGroups = useMemo(() => {
    const k = kw.trim()
    const catMatch = (c: string): boolean =>
      !cat || (cat === '__none' ? !c : c === cat)
    return groups.filter((g) => {
      if (!catMatch(g.category)) return false
      // 选了供货商就只留这家报过的品名，但「各家报价」那列照旧显示别家，方便当场比
      if (sup && !g.latest.some((x) => x.supplier === sup)) return false
      if (!k) return true
      return (
        g.name.includes(k) ||
        g.category.includes(k) ||
        g.unit.includes(k) ||
        g.spec.includes(k) ||
        g.latest.some((x) => x.supplier.includes(k))
      )
    })
  }, [groups, kw, cat, sup])

  const stats = useMemo(() => {
    const monthKey = todayStr().slice(0, 7)
    const suppliers = new Set(items.map((i) => i.supplier))
    const monthCount = items.filter((i) => i.date.startsWith(monthKey)).length
    const diffGroups = groups.filter((g) => g.max > g.min).length
    const uncat = groups.filter((g) => !g.category).length
    return {
      names: groups.length,
      suppliers: suppliers.size,
      monthCount,
      diffGroups,
      uncat
    }
  }, [items, groups])

  const detail = useMemo(() => {
    const k = kw.trim()
    const catMatch = (c: string): boolean =>
      !cat || (cat === '__none' ? !c : c === cat)
    return items
      .filter((i) => {
        if (!catMatch(i.category || guessQuoteCategory(i.name))) return false
        if (sup && i.supplier !== sup) return false
        return (
          !k ||
          i.name.includes(k) ||
          (i.category || '').includes(k) ||
          i.unit.includes(k) ||
          i.spec.includes(k) ||
          i.supplier.includes(k)
        )
      })
      .slice()
      .sort((a, b) => (a.date === b.date ? b.updatedAt - a.updatedAt : b.date.localeCompare(a.date)))
  }, [items, kw, cat, sup])

  /** 筛选下拉用的供货商清单，按拼音排，空名过滤掉 */
  const supOptions = useMemo(
    () =>
      [...new Set(items.map((i) => i.supplier).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b, 'zh')
      ),
    [items]
  )

  // 边填边存草稿：停手 600ms 落一次盘，关窗、切页面都不会把敲的东西弄丢
  useEffect(() => {
    if (!draft || draft.id) return
    const hasContent = !!(
      draft.name.trim() ||
      draft.price.trim() ||
      draft.spec.trim() ||
      draft.supplier.trim()
    )
    if (!hasContent) return
    const t = setTimeout(() => {
      void window.quoteApi
        .saveDraft({
          savedAt: new Date().toISOString(),
          name: draft.name,
          category: draft.category,
          unit: draft.unit,
          spec: draft.spec,
          supplier: draft.supplier,
          price: draft.price,
          date: draft.date,
          freight: draft.freight,
          note: draft.note
        })
        .catch(() => {})
    }, 600)
    return () => clearTimeout(t)
  }, [draft])

  const openNew = async (): Promise<void> => {
    setError('')
    setQuick('')
    setQuickMsg('')
    setDraftHint('')
    // 上次填到一半没存，直接接着填，别让人重敲一遍
    const saved = await window.quoteApi.loadDraft().catch(() => null)
    if (saved && (saved.name.trim() || saved.price.trim())) {
      setDraft({
        name: saved.name,
        category: saved.category,
        unit: saved.unit,
        spec: saved.spec,
        supplier: saved.supplier,
        price: saved.price,
        date: saved.date || todayStr(),
        freight: saved.freight,
        note: saved.note,
        packSplit: true
      })
      // savedAt 是 ISO 的 UTC 串，直接截出来会差 8 小时，得按本地时间重排
      let at = ''
      const when = new Date(saved.savedAt)
      if (saved.savedAt && !Number.isNaN(when.getTime())) {
        const p2 = (n: number): string => String(n).padStart(2, '0')
        at = `${p2(when.getMonth() + 1)}-${p2(when.getDate())} ${p2(when.getHours())}:${p2(when.getMinutes())}`
      }
      setDraftHint(at ? `上次填到一半（${at}），已经帮你填回去了` : '上次填到一半，已经帮你填回去了')
      return
    }
    setDraft(blankDraft())
  }

  /** 清掉草稿重来 */
  const dropDraft = async (): Promise<void> => {
    await window.quoteApi.clearDraft().catch(() => {})
    setDraftHint('')
    setDraft(blankDraft())
  }

  /** 整行拆进表单。缺品名或单价就不硬存，提示他补 */
  const fillQuick = (): void => {
    if (!draft) return
    const raw = quick.trim()
    if (!raw) return
    const p = parseLine(raw, supOptions)
    if (!p.hit) {
      setQuickMsg('这行没看出东西，按「品名 供货商 规格 价格」排一下')
      return
    }
    const miss: string[] = []
    if (!p.name && !draft.name) miss.push('品名')
    if (!p.price && !draft.price) miss.push('单价')
    setDraft({
      ...draft,
      name: p.name || draft.name,
      category: p.name ? guessQuoteCategory(p.name) : draft.category,
      unit: p.unit || draft.unit,
      spec: p.spec || draft.spec,
      supplier: p.supplier || draft.supplier,
      price: p.price || draft.price,
      note: [draft.note, p.note].filter(Boolean).join(' '),
      packSplit: true
    })
    setQuick('')
    setQuickMsg(miss.length ? `还差${miss.join('、')}，补一下再存` : '拆好了，核对一眼再存')
  }

  const openEdit = (q: QuoteRecord): void => {
    setError('')
    setDraft({
      id: q.id,
      name: q.name,
      category: q.category || guessQuoteCategory(q.name),
      unit: q.unit,
      spec: q.spec,
      supplier: q.supplier,
      price: String(q.price),
      date: q.date,
      freight: q.freight,
      note: q.note,
      packSplit: true
    })
  }

  /** 保存前先把能想到的冲突挑出来问一句 */
  const submit = async (): Promise<void> => {
    if (!draft) return
    const name = draft.name.trim()
    const supplier = draft.supplier.trim()
    const price = Number(draft.price)

    if (!name) return setError('品名不能空着')
    if (!supplier) return setError('供货商不能空着')
    if (!draft.unit.trim()) return setError('单位得填，单价是按哪个单位算的：斤 / 件 / 袋…')
    if (!Number.isFinite(price) || price <= 0) return setError('单价得是个大于 0 的数')

    const unit = draft.unit.trim()
    const spec = draft.spec.trim()

    // 整件/整箱的价，按规格折成最小单位再存：100 元/件 ÷ 20包/件 ＝ 5.00 元/包
    const packed = draft.packSplit ? splitPack(price, unit, spec) : null
    const saveUnit = packed ? packed.unit : unit
    const savePrice = packed ? packed.price : price

    // 同一家同一天同一个品名已经报过一次价，多半是重复点
    const dup = items.find(
      (q) =>
        q.id !== draft.id &&
        q.name === name &&
        q.unit === saveUnit &&
        q.spec === spec &&
        q.supplier === supplier &&
        q.date === draft.date
    )
    if (dup) {
      const ok = window.confirm(
        `「${supplier}」在 ${draft.date} 已经报过 ${name} ${money(dup.price)} 元。\n\n还是要再记一笔 ${money(savePrice)} 元吗？（记两笔会当成两次报价，比价时只认最后一条）`
      )
      if (!ok) return
    }

    // 跟这家上一次比，跳得太狠多半是输错了
    const prevSame = items
      .filter(
        (q) =>
          q.id !== draft.id &&
          q.name === name &&
          q.unit === saveUnit &&
          q.supplier === supplier &&
          q.date < draft.date
      )
      .sort((a, b) => b.date.localeCompare(a.date))[0]
    if (prevSame) {
      const ratio = savePrice / prevSame.price
      if (ratio > 1.5 || ratio < 0.67) {
        const ok = window.confirm(
          `上次 ${prevSame.date} 记的是 ${money(prevSame.price)} 元，这次 ${money(savePrice)} 元，差得有点多。\n\n确认没写错？`
        )
        if (!ok) return
      }
    }

    setBusy(true)
    try {
      const next = await window.quoteApi.save({
        id: draft.id,
        name,
        category: draft.category || guessQuoteCategory(name),
        unit: saveUnit,
        spec,
        supplier,
        price: savePrice,
        date: draft.date,
        freight: draft.freight,
        note: draft.note
      })
      setItems(next.items)
      // 存进去了草稿就没用了，留着下次打开反而会把它当没填完的东西填回来
      if (!draft.id) void window.quoteApi.clearDraft().catch(() => {})
      setDraftHint('')
      setDraft(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (q: QuoteRecord): Promise<void> => {
    if (!window.confirm(`删掉「${q.date} ${q.supplier} ${q.name} ${money(q.price)}」这条报价？`)) return
    const next = await window.quoteApi.remove(q.id)
    setItems(next.items)
  }

  /** 弹窗里实时算：这个整件价按规格拆下来是几块钱一个最小单位 */
  const packPreview = useMemo(() => {
    if (!draft) return null
    const p = Number(draft.price)
    if (!Number.isFinite(p) || p <= 0) return null
    return splitPack(p, draft.unit, draft.spec)
  }, [draft])

  return (
    <div className="qt-page">
      <div className="ent-head">
        <div>
          <h2>食材报价表</h2>
          <p className="ent-sub">
            记清谁家、哪天、什么价。同品名同规格每次报价都留一条，才比得出涨跌。
          </p>
        </div>
        <div className="ent-actions">
          <select
            className="qt-cat-filter"
            value={cat}
            onChange={(e) => setCat(e.target.value)}
            title="按食材品类筛"
          >
            <option value="">全部品类</option>
            {QUOTE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
            <option value="__none">未分类</option>
          </select>
          <select
            className="qt-cat-filter"
            value={sup}
            onChange={(e) => setSup(e.target.value)}
            title="按供货商筛：只看这家报过的货，右边仍显示别家价"
          >
            <option value="">全部供货商</option>
            {supOptions.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <input
            className="qt-search"
            placeholder="搜品名、规格或供货商"
            value={kw}
            onChange={(e) => setKw(e.target.value)}
          />
          <button className="btn btn-primary" onClick={() => void openNew()}>
            ＋ 记一笔报价
          </button>
        </div>
      </div>

      <div className="pur-stats">
        <div className="pur-stat">
          <span>品名</span>
          <strong>{stats.names}</strong>
          <em>个</em>
        </div>
        <div className="pur-stat">
          <span>报价供货商</span>
          <strong>{stats.suppliers}</strong>
          <em>家</em>
        </div>
        <div className="pur-stat">
          <span>本月报价</span>
          <strong>{stats.monthCount}</strong>
          <em>条</em>
        </div>
        <div className="pur-stat">
          <span>能比出价差</span>
          <strong>{stats.diffGroups}</strong>
          <em>个品名有高低价</em>
        </div>
        <div className={`pur-stat${stats.uncat > 0 ? ' pur-stat-warn' : ''}`}>
          <span>未分类</span>
          <strong>{stats.uncat}</strong>
          <em>个品名</em>
        </div>
      </div>

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>比价</h3>
          <span className="sl-sec-hint">
            同一品名同一规格，每家只算最新一条，按便宜到贵排。点供货商名字＝以后固定从他家买，再点一次取消
          </span>
        </div>
        <div className="ent-table-wrap qt-wrap">
          <table className="ent-table qt-table">
            <colgroup>
              <col style={{ width: 130 }} />
              <col style={{ width: 84 }} />
              <col style={{ width: 58 }} />
              <col style={{ width: 112 }} />
              <col style={{ width: 240 }} />
              <col style={{ width: 74 }} />
              <col style={{ width: 74 }} />
              <col style={{ width: 74 }} />
              <col style={{ width: 104 }} />
            </colgroup>
            <thead>
              <tr>
                <th>品名</th>
                <th>品类</th>
                <th>单位</th>
                <th>规格</th>
                <th>各家报价（从低到高）</th>
                <th>最低</th>
                <th>最高</th>
                <th>价差</th>
                <th>最新报价</th>
              </tr>
            </thead>
            <tbody>
              {shownGroups.length === 0 && (
                <tr>
                  <td colSpan={9} className="pur-empty">
                    没搜到。换个词，或者点右上角「＋ 记一笔报价」。
                  </td>
                </tr>
              )}
              {shownGroups.map((g) => (
                <tr key={g.key}>
                  <td className="pur-name">{g.name}</td>
                  <td>
                    <CatTag cat={g.category} />
                  </td>
                  <td>{g.unit || '—'}</td>
                  <td>{g.spec || '—'}</td>
                  <td>
                    <div className="qt-tags">
                      {g.latest.map((x) => {
                        const isPin = pinned[`${g.name}|${g.unit}`] === x.supplier
                        return (
                          <span
                            key={x.id}
                            className={`qt-tag${x.price === g.min && g.max > g.min ? ' qt-tag-low' : ''}${
                              isPin ? ' qt-tag-pin' : ''
                            }`}
                            title={`${x.date} 报价${x.freight ? '（含运费）' : '（不含运费）'}\n点击＝以后固定从 ${x.supplier} 买`}
                            onClick={() => void togglePin(g.name, g.unit, x.supplier)}
                          >
                            {isPin && <i className="qt-pin-mark">✓</i>}
                            {x.supplier} {money(x.price)}
                            {x.delta !== null && x.delta !== 0 && (
                              <b className={x.delta > 0 ? 'qt-up' : 'qt-down'}>
                                {x.delta > 0 ? '↑' : '↓'}
                                {money(Math.abs(x.delta))}
                              </b>
                            )}
                          </span>
                        )
                      })}
                    </div>
                  </td>
                  <td className="pur-num">{money(g.min)}</td>
                  <td className="pur-num">{g.max > g.min ? money(g.max) : '—'}</td>
                  <td className={`pur-num${g.max > g.min ? ' pur-owe' : ''}`}>
                    {g.max > g.min ? money(Number((g.max - g.min).toFixed(2))) : '—'}
                  </td>
                  <td
                    className="qt-fresh"
                    title={`${g.lastDate} 这天 ${g.fresh.count} 家报了价，最便宜是 ${g.fresh.supplier} ${money(g.fresh.price)}`}
                  >
                    <b>{money(g.fresh.price)}</b>
                    <em>
                      {g.fresh.supplier} · {g.lastDate.slice(5)}
                    </em>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>报价明细</h3>
          <span className="sl-sec-hint">每条都留着，行内能改、能删</span>
        </div>
        <div className="ent-table-wrap qt-wrap qt-wrap-detail">
          <table className="ent-table qt-table">
            <colgroup>
              <col style={{ width: 92 }} />
              <col style={{ width: 120 }} />
              <col style={{ width: 84 }} />
              <col style={{ width: 58 }} />
              <col style={{ width: 88 }} />
              <col style={{ width: 92 }} />
              <col style={{ width: 78 }} />
              <col style={{ width: 62 }} />
              <col />
              <col style={{ width: 110 }} />
            </colgroup>
            <thead>
              <tr>
                <th>报价日</th>
                <th>品名</th>
                <th>品类</th>
                <th>单位</th>
                <th>规格</th>
                <th>供货商</th>
                <th>单价</th>
                <th>运费</th>
                <th>备注</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {detail.length === 0 && (
                <tr>
                  <td colSpan={10} className="pur-empty">
                    还没有报价记录。
                  </td>
                </tr>
              )}
              {detail.map((q) => (
                <tr key={q.id}>
                  <td>{q.date}</td>
                  <td className="pur-name">{q.name}</td>
                  <td>
                    <CatTag cat={q.category || guessQuoteCategory(q.name)} />
                  </td>
                  <td>{q.unit || '—'}</td>
                  <td>{q.spec || '—'}</td>
                  <td>{q.supplier}</td>
                  <td className="pur-num">{money(q.price)}</td>
                  <td>{q.freight ? '含' : <span className="pur-owe">不含</span>}</td>
                  <td className="pur-note">{q.note || '—'}</td>
                  <td>
                    <div className="pur-ops">
                      <button className="btn btn-ghost" onClick={() => openEdit(q)}>
                        改
                      </button>
                      <button className="btn btn-ghost" onClick={() => void remove(q)}>
                        删
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {draft && (
        <div className="ent-mask" onClick={() => !busy && setDraft(null)}>
          <div className="ent-dialog" onClick={(e) => e.stopPropagation()}>
            <h3>{draft.id ? '改这笔报价' : '记一笔报价'}</h3>
            {draftHint && (
              <div className="qt-draft-tip">
                <span>{draftHint}</span>
                <button type="button" onClick={() => void dropDraft()}>
                  清空重来
                </button>
              </div>
            )}
            {!draft.id && (
              <div className="qt-quick">
                <input
                  value={quick}
                  onChange={(e) => {
                    setQuick(e.target.value)
                    setQuickMsg('')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      fillQuick()
                    }
                  }}
                  placeholder="整行贴进来，回车拆：40/50大虾 叶子 24斤/件 420元"
                />
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={fillQuick}
                  disabled={!quick.trim()}
                >
                  填进下面
                </button>
                {quickMsg && <em className="qt-quick-msg">{quickMsg}</em>}
              </div>
            )}
            <div className="qt-form">
              <label className="qt-field">
                <span>品名</span>
                <input
                  value={draft.name}
                  onChange={(e) => {
                    const v = e.target.value
                    // 品类没手动改过就跟着品名自动猜，改过就尊重手选的
                    const oldGuess = guessQuoteCategory(draft.name)
                    const auto = !draft.category || draft.category === oldGuess
                    setDraft({
                      ...draft,
                      name: v,
                      category: auto ? guessQuoteCategory(v) : draft.category
                    })
                  }}
                  placeholder="五花肉"
                />
              </label>
              <label className="qt-field">
                <span>品类</span>
                <select
                  value={draft.category}
                  onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                >
                  <option value="">未分类</option>
                  {QUOTE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
              <label className="qt-field">
                <span>单位</span>
                <input
                  list="qt-unit-list"
                  value={draft.unit}
                  onChange={(e) => setDraft({ ...draft, unit: e.target.value })}
                  placeholder="斤"
                />
              </label>
              <datalist id="qt-unit-list">
                <option value="斤" />
                <option value="公斤" />
                <option value="件" />
                <option value="箱" />
                <option value="袋" />
                <option value="桶" />
                <option value="瓶" />
                <option value="盒" />
                <option value="把" />
              </datalist>
              <label className="qt-field">
                <span>规格</span>
                <input
                  value={draft.spec}
                  onChange={(e) => setDraft({ ...draft, spec: e.target.value })}
                  placeholder="包装说明，可不填：20L / 25kg"
                />
              </label>
              <label className="qt-field">
                <span>供货商</span>
                <input
                  value={draft.supplier}
                  onChange={(e) => setDraft({ ...draft, supplier: e.target.value })}
                  placeholder="李强"
                />
              </label>
              <label className="qt-field">
                <span>单价</span>
                <input
                  type="number"
                  step="0.01"
                  value={draft.price}
                  onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                  placeholder="13.50"
                />
              </label>
              {packPreview && (
                <label className="qt-field qt-field-wide qt-pack">
                  <input
                    type="checkbox"
                    checked={draft.packSplit}
                    onChange={(e) => setDraft({ ...draft, packSplit: e.target.checked })}
                  />
                  <span>
                    按最小单位存：<b>{money(packPreview.price)} 元/{packPreview.unit}</b>
                    <em>
                      （{money(Number(draft.price))} 元/{draft.unit.trim()} ÷ {packPreview.count}
                      {packPreview.unit}）
                    </em>
                  </span>
                </label>
              )}
              <label className="qt-field">
                <span>报价日</span>
                <input
                  type="date"
                  value={draft.date}
                  onChange={(e) => setDraft({ ...draft, date: e.target.value })}
                />
              </label>
              <label className="qt-field qt-field-check">
                <input
                  type="checkbox"
                  checked={draft.freight}
                  onChange={(e) => setDraft({ ...draft, freight: e.target.checked })}
                />
                <span>这个价含运费（不勾＝不含）</span>
              </label>
              <label className="qt-field qt-field-wide">
                <span>备注</span>
                <input
                  value={draft.note}
                  onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                  placeholder="选填，比如：这批肥一点"
                />
              </label>
            </div>
            {error && <div className="qt-err">{error}</div>}
            <div className="qt-card-ops">
              <button className="btn btn-ghost" onClick={() => setDraft(null)} disabled={busy}>
                取消
              </button>
              <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
                {busy ? '存…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="ent-sync">
        <div className="ent-sync-title">从比价明细导入（可选）</div>
        <LedgerPanel focus="quotes" />
      </div>
    </div>
  )
}