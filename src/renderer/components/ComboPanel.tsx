import { useEffect, useMemo, useState } from 'react'
import type { ComboItem, ComboRecord } from '../../main/services/combo.service'
import { COMBO_GROUPS, COMBO_KINDS } from '../../main/services/combo.const'
import type { DishItem } from '../../main/services/dish.service'

function money(n: number): string {
  return n.toFixed(2)
}

/** 菜品库的分类 → 套餐里怎么分组，看着像菜单 */
function groupOfDish(cat: string): string {
  if (cat === '汤羹') return '汤'
  if (cat === '主食') return '主食'
  if (cat === '凉菜') return '凉菜'
  if (cat === '素菜') return '素菜'
  if (cat === '热菜' || cat === '特色菜' || cat === '甜品') return '热菜'
  return '菜品'
}

interface Draft {
  id?: string
  name: string
  kind: string
  price: string
  items: ComboItem[]
  note: string
}

function blankDraft(): Draft {
  return { name: '', kind: '散客套餐', price: '', items: [], note: '' }
}

/** 一套套餐算完账的样子 */
interface Calculated {
  rec: ComboRecord
  /** 按当前菜品库单价合计 */
  sum: number
  /** 单点合计 － 套餐价。正数＝客户省了 */
  save: number
  /** 菜品库里找不到的菜，名字列出来 */
  missing: string[]
  groups: Array<{ group: string; rows: Array<{ item: ComboItem; price: number; here: boolean; nowName: string }> }>
}

export default function ComboPanel() {
  const [combos, setCombos] = useState<ComboRecord[]>([])
  const [dishes, setDishes] = useState<DishItem[]>([])
  const [kw, setKw] = useState('')
  const [kind, setKind] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = async (): Promise<void> => {
    const [c, d] = await Promise.all([window.comboApi.get(), window.dishApi.get()])
    setCombos(c.items)
    setDishes(d.items)
  }

  useEffect(() => {
    void load()
  }, [])

  /** 菜品库按 id 建索引，也按名字兜一层（老数据可能只有名字） */
  const dishById = useMemo(() => {
    const m = new Map<string, DishItem>()
    for (const d of dishes) m.set(d.id, d)
    return m
  }, [dishes])

  const dishByName = useMemo(() => {
    const m = new Map<string, DishItem>()
    for (const d of dishes) if (!m.has(d.name)) m.set(d.name, d)
    return m
  }, [dishes])

  const calc = useMemo<Calculated[]>(() => {
    return combos.map((rec) => {
      let sum = 0
      const missing: string[] = []
      const byGroup = new Map<string, Calculated['groups'][number]['rows']>()

      for (const item of rec.items) {
        const hit = dishById.get(item.dishId) || dishByName.get(item.name)
        const price = hit && hit.price > 0 ? hit.price : 0
        if (!hit) missing.push(item.name)
        sum += price
        const g = item.group || '菜品'
        const arr = byGroup.get(g)
        const row = { item, price, here: !!hit, nowName: hit ? hit.name : '' }
        if (arr) arr.push(row)
        else byGroup.set(g, [row])
      }

      const groups = COMBO_GROUPS.filter((g) => byGroup.has(g)).map((g) => ({
        group: g as string,
        rows: byGroup.get(g) as Calculated['groups'][number]['rows']
      }))
      // 不在预设分组里的（比如手填的）挂到最后，别丢
      for (const [g, rows] of byGroup) {
        if (!(COMBO_GROUPS as readonly string[]).includes(g)) groups.push({ group: g, rows })
      }

      return { rec, sum, save: Number((sum - rec.price).toFixed(2)), missing, groups }
    })
  }, [combos, dishById, dishByName])

  const shown = useMemo(() => {
    const k = kw.trim()
    return calc
      .filter((c) => {
        if (kind && c.rec.kind !== kind) return false
        if (!k) return true
        return (
          c.rec.name.includes(k) ||
          c.rec.items.some((i) => i.name.includes(k))
        )
      })
      .slice()
      .sort((a, b) => {
        if (a.rec.kind !== b.rec.kind) return a.rec.kind === '宴席' ? -1 : 1
        return a.rec.price - b.rec.price
      })
  }, [calc, kw, kind])

  const stats = useMemo(() => {
    const banquet = calc.filter((c) => c.rec.kind === '宴席').length
    const set = calc.filter((c) => c.rec.kind === '散客套餐').length
    const avg =
      calc.length > 0
        ? calc.reduce((s, c) => s + (c.sum > 0 ? (c.save / c.sum) * 100 : 0), 0) / calc.length
        : 0
    const bad = calc.filter((c) => c.save < 0).length
    return { total: calc.length, banquet, set, avg, bad }
  }, [calc])

  const openNew = (): void => {
    setError('')
    setDraft(blankDraft())
  }

  const openEdit = (rec: ComboRecord): void => {
    setError('')
    setDraft({
      id: rec.id,
      name: rec.name,
      kind: rec.kind,
      price: String(rec.price),
      items: rec.items.map((i) => ({ ...i })),
      note: rec.note
    })
  }

  const submit = async (): Promise<void> => {
    if (!draft) return
    const name = draft.name.trim()
    const price = Number(draft.price)
    if (!name) return setError('套餐名不能空着')
    if (!Number.isFinite(price) || price <= 0) return setError('售价得是个大于 0 的数')
    if (draft.items.length === 0) return setError('套餐里至少得有一道菜')
    if (draft.items.some((i) => !i.name.trim())) return setError('有菜没选名字，检查一下清单')

    setBusy(true)
    try {
      const next = await window.comboApi.save({
        id: draft.id,
        name,
        kind: draft.kind,
        price,
        items: draft.items,
        note: draft.note
      })
      setCombos(next.items)
      setDraft(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (rec: ComboRecord): Promise<void> => {
    if (!window.confirm(`删掉「${rec.name} ${money(rec.price)} 元」这套？`)) return
    const next = await window.comboApi.remove(rec.id)
    setCombos(next.items)
  }

  /** 弹窗里加一道菜：默认挂到该菜品库分类对应的分组 */
  const addItem = (dishId: string): void => {
    if (!draft) return
    const d = dishById.get(dishId)
    if (!d) return
    if (draft.items.some((i) => i.name === d.name)) {
      setError(`「${d.name}」已经在这套里了`)
      return
    }
    setError('')
    setDraft({
      ...draft,
      items: [...draft.items, { dishId: d.id, name: d.name, group: groupOfDish(d.category) }]
    })
  }

  /** 菜品库按分类分组，下拉里好找 */
  const dishGroups = useMemo(() => {
    const m = new Map<string, DishItem[]>()
    for (const d of dishes) {
      if (!(d.price > 0)) continue
      const arr = m.get(d.category)
      if (arr) arr.push(d)
      else m.set(d.category, [d])
    }
    return [...m.entries()].map(([cat, list]) => ({
      cat,
      list: list.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    }))
  }, [dishes])

  return (
    <div className="cb-page">
      <div className="ent-head">
        <div>
          <h2>套餐</h2>
          <p className="ent-sub">
            一套卖多少钱、里面有哪几道菜。单点合计按菜品库现价实时算，菜价一改这里立刻跟着变。
          </p>
        </div>
        <div className="ent-actions">
          <select className="qt-cat-filter" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">全部类型</option>
            {COMBO_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <input
            className="qt-search"
            placeholder="搜套餐名或菜名"
            value={kw}
            onChange={(e) => setKw(e.target.value)}
          />
          <button className="btn btn-primary" onClick={openNew}>
            ＋ 新建套餐
          </button>
        </div>
      </div>

      <div className="pur-stats">
        <div className="pur-stat">
          <span>套餐</span>
          <strong>{stats.total}</strong>
          <em>套</em>
        </div>
        <div className="pur-stat">
          <span>宴席</span>
          <strong>{stats.banquet}</strong>
          <em>套</em>
        </div>
        <div className="pur-stat">
          <span>散客套餐</span>
          <strong>{stats.set}</strong>
          <em>套</em>
        </div>
        <div className="pur-stat">
          <span>平均让利</span>
          <strong>{stats.avg.toFixed(1)}</strong>
          <em>%</em>
        </div>
        <div className={`pur-stat${stats.bad > 0 ? ' pur-stat-warn' : ''}`}>
          <span>比单点还贵</span>
          <strong>{stats.bad}</strong>
          <em>套</em>
        </div>
      </div>

      <div className="cb-grid">
        {shown.length === 0 && <div className="cb-empty">没有符合条件的套餐。</div>}
        {shown.map((c) => (
          <div className="cb-card" key={c.rec.id}>
            <div className="cb-card-head">
              <div>
                <h3>{c.rec.name}</h3>
                <span className={`cb-kind${c.rec.kind === '宴席' ? ' cb-kind-banquet' : ''}`}>
                  {c.rec.kind}
                </span>
              </div>
              <div className="cb-price">
                <strong>{money(c.rec.price)}</strong>
                <em>元/桌</em>
              </div>
            </div>

            <div className="cb-sum">
              <span>单点合计</span>
              <b>{money(c.sum)}</b>
              <span className={`cb-save${c.save < 0 ? ' cb-save-bad' : ''}`}>
                {c.save >= 0 ? `省 ${money(c.save)}（${((c.save / (c.sum || 1)) * 100).toFixed(1)}%）` : `贵 ${money(-c.save)}（客户多花）`}
              </span>
            </div>

            <div className="cb-body">
              {c.groups.map((g) => (
                <div className="cb-group" key={g.group}>
                  <div className="cb-group-name">{g.group}</div>
                  <ul>
                    {g.rows.map((r) => (
                      <li key={`${g.group}-${r.item.name}`} className={r.here ? '' : 'cb-li-miss'}>
                        <span className="cb-dish">{r.item.name}</span>
                        <span className="cb-dish-price">{r.here ? money(r.price) : '库里没有'}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>

            <div className="cb-ops">
              <button className="btn btn-ghost" onClick={() => openEdit(c.rec)}>
                改
              </button>
              <button className="btn btn-ghost" onClick={() => void remove(c.rec)}>
                删
              </button>
            </div>
          </div>
        ))}
      </div>

      {draft && (
        <div className="ent-mask" onClick={() => !busy && setDraft(null)}>
          <div className="ent-dialog cb-dialog" onClick={(e) => e.stopPropagation()}>
            <h3>{draft.id ? '改套餐' : '新建套餐'}</h3>
            <div className="qt-form">
              <label className="qt-field">
                <span>套餐名</span>
                <input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="家有喜事宴"
                />
              </label>
              <label className="qt-field">
                <span>类型</span>
                <select
                  value={draft.kind}
                  onChange={(e) => setDraft({ ...draft, kind: e.target.value })}
                >
                  {COMBO_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>
              <label className="qt-field">
                <span>售价（元/桌）</span>
                <input
                  type="number"
                  step="1"
                  value={draft.price}
                  onChange={(e) => setDraft({ ...draft, price: e.target.value })}
                  placeholder="650"
                />
              </label>
              <label className="qt-field">
                <span>加一道菜</span>
                <select value="" onChange={(e) => addItem(e.target.value)}>
                  <option value="">— 从菜品库选 —</option>
                  {dishGroups.map((g) => (
                    <optgroup key={g.cat} label={g.cat}>
                      {g.list.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}（{money(d.price)}）
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            </div>

            <div className="cb-edit-list">
              {draft.items.length === 0 && <div className="cb-empty">还没加菜。</div>}
              {draft.items.map((it, idx) => (
                <div className="cb-edit-row" key={`${it.name}-${idx}`}>
                  <span className="cb-edit-name">{it.name}</span>
                  <select
                    value={it.group}
                    onChange={(e) => {
                      const items = draft.items.slice()
                      items[idx] = { ...items[idx], group: e.target.value }
                      setDraft({ ...draft, items })
                    }}
                  >
                    {COMBO_GROUPS.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                  <span className="cb-edit-price">
                    {(() => {
                      const hit = dishById.get(it.dishId) || dishByName.get(it.name)
                      return hit && hit.price > 0 ? money(hit.price) : '—'
                    })()}
                  </span>
                  <button
                    className="btn btn-ghost"
                    onClick={() =>
                      setDraft({ ...draft, items: draft.items.filter((_, i) => i !== idx) })
                    }
                  >
                    拿掉
                  </button>
                </div>
              ))}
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
    </div>
  )
}
