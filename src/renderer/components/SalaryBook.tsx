import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  DEFAULT_PARAMS,
  MONTH_LABELS,
  SALARY_MODES,
  calcMonth,
  calcYear,
  dutyLabel,
  explain,
  monthTotal,
  normDuty,
  yearTotal,
  type Employee,
  type SalaryMode,
  type SalaryParams
} from '../../main/services/salary.calc'
import type { SalaryData } from '../../main/services/salary.service'
import type { LedgerData, PurchaseItem } from '../../main/services/ledger.service'

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 带千分位的整数，金额都是四舍五入到元的 */
function num(n: number): string {
  const neg = n < 0
  return `${neg ? '-' : ''}${Math.abs(Math.round(n)).toLocaleString('zh-CN')}`
}

function money(n: number | null): string {
  return n === null ? '—' : `¥${num(n)}`
}

/**
 * 一条工资记录实际发出去多少钱。
 * 按规矩是「结算」填金额、费用填 0；但要是有人在消耗成本页把数填进了费用栏，
 * 结算就会是 0，这里兜底取费用栏，免得这笔钱在账上消失。
 */
function paidOf(p: PurchaseItem): number {
  return p.settle > 0 ? p.settle : p.amount
}

const NEW_KEY = '__new__'

export default function SalaryBook() {
  const [data, setData] = useState<SalaryData | null>(null)
  const [error, setError] = useState('')
  const [keyword, setKeyword] = useState('')
  const [adding, setAdding] = useState(false)
  /** 月表格子里正在输入的天数，key = `${empId}-${monthIndex}`，落盘后清掉 */
  const [dutyDraft, setDutyDraft] = useState<Record<string, string>>({})
  /** 档案行的编辑草稿，key = empId（新增用 NEW_KEY） */
  const [empDraft, setEmpDraft] = useState<Record<string, Record<string, string>>>({})
  const [busy, setBusy] = useState(false)

  const params: SalaryParams = data?.params ?? DEFAULT_PARAMS
  const employees = data?.employees ?? []
  const nowMonth = todayStr().slice(0, 7)
  const monthIndex = Math.max(0, Math.min(11, Number(nowMonth.slice(5, 7)) - 1))

  /** 工资发放流水不是另存的，就是账本里 kind='工资' 的那几条，两边读同一份 */
  const [ledger, setLedger] = useState<LedgerData | null>(null)
  const [payOpen, setPayOpen] = useState(false)
  const [paySaving, setPaySaving] = useState(false)
  const [payForm, setPayForm] = useState({ date: todayStr(), name: '', amount: '', note: '' })

  const loadLedger = useCallback(async () => {
    try {
      setLedger(await window.ledgerApi.get())
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  const load = useCallback(async () => {
    try {
      const [d, l] = await Promise.all([window.salaryApi.get(), window.ledgerApi.get()])
      setData(d)
      setLedger(l)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const shown = useMemo(() => {
    const k = keyword.trim()
    return k ? employees.filter((e) => e.name.includes(k)) : employees
  }, [employees, keyword])

  const stats = useMemo(() => {
    const active = employees.filter((e) => e.status === '在职').length
    const monthFilled = employees.filter((e) => e.months[monthIndex] !== null).length
    return {
      active,
      monthFilled,
      monthNow: monthTotal(employees, monthIndex, params),
      year: yearTotal(employees, params)
    }
  }, [employees, params, monthIndex])

  /** 账本里所有工资记录，按日期倒序（同一天的新记录排前面） */
  const pays = useMemo(
    () =>
      (ledger?.purchases ?? [])
        .filter((p) => p.kind === '工资')
        .slice()
        .sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1)),
    [ledger]
  )

  const paidTotal = useMemo(() => pays.reduce((s, p) => s + paidOf(p), 0), [pays])

  /** 本月发出去的、今天发出去的，各多少 */
  const paidStat = useMemo(() => {
    const today = todayStr()
    const mk = today.slice(0, 7)
    let mo = 0
    let td = 0
    let n = 0
    for (const p of pays) {
      if (!p.date.startsWith(mk)) continue
      const v = paidOf(p)
      mo += v
      n += 1
      if (p.date === today) td += v
    }
    return { mo, td, n }
  }, [pays])

  /** 还欠多少：应发减已发。全年应发空着（一个人都没登记）时为 null，不硬凑成负数 */
  const owed = stats.year === null ? null : stats.year - paidTotal

  /** 按名字归集已发金额，顺手挑出「账上有、档案里没这个人」的钱 */
  const payByPerson = useMemo(() => {
    const map = new Map<string, number>()
    const known = new Set(employees.map((e) => e.name))
    let stray = 0
    for (const p of pays) {
      const n = p.supplier.trim()
      const v = paidOf(p)
      map.set(n, (map.get(n) ?? 0) + v)
      if (!known.has(n)) stray += v
    }
    return { map, stray }
  }, [pays, employees])

  const savePay = async (): Promise<void> => {
    const name = payForm.name.trim()
    const amt = Number(payForm.amount)
    if (!name) {
      setError('「发给谁」没填')
      return
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      setError('金额得是个大于 0 的数')
      return
    }
    setPaySaving(true)
    try {
      await window.ledgerApi.savePurchase({
        date: payForm.date,
        kind: '工资',
        supplier: name,
        amount: 0,
        settle: amt,
        note: payForm.note.trim() || undefined
      })
      await loadLedger()
      setPayOpen(false)
      setPayForm({ date: todayStr(), name: '', amount: '', note: '' })
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setPaySaving(false)
    }
  }

  const delPay = async (item: PurchaseItem): Promise<void> => {
    const ok = window.confirm(`删掉这条？\n${item.date}  ${item.supplier}  ¥${num(paidOf(item))}`)
    if (!ok) return
    try {
      await window.ledgerApi.deletePurchase(item.id)
      await loadLedger()
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /** 某格显示的天数：草稿优先，否则用存档值 */
  const dutyOf = (emp: Employee, i: number): string => {
    const k = `${emp.id}-${i}`
    const d = dutyDraft[k]
    if (d !== undefined) return d
    const v = emp.months[i]
    return v === null ? '' : String(v)
  }

  const commitDuty = async (emp: Employee, i: number): Promise<void> => {
    const k = `${emp.id}-${i}`
    const raw = dutyOf(emp, i)
    const v = normDuty(raw)
    const clear = (): void => {
      setDutyDraft((prev) => {
        if (!(k in prev)) return prev
        const next = { ...prev }
        delete next[k]
        return next
      })
    }
    if (v === (emp.months[i] ?? null)) {
      clear()
      return
    }
    setBusy(true)
    try {
      const next = await window.salaryApi.setDuty(emp.id, i, v)
      setData(next)
      clear()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  /** 档案字段读值：草稿优先 */
  const archOf = (emp: Employee, field: keyof Employee): string => {
    const d = empDraft[emp.id]
    if (d && field in d) return d[field]
    const v = emp[field]
    return v === null || v === undefined ? '' : String(v)
  }

  const setArch = (id: string, field: string, value: string): void => {
    setEmpDraft((prev) => ({ ...prev, [id]: { ...(prev[id] ?? {}), [field]: value } }))
  }

  const commitEmployee = async (emp: Employee): Promise<void> => {
    const d = empDraft[emp.id]
    if (!d) return
    setBusy(true)
    try {
      const next = await window.salaryApi.saveEmployee({
        id: emp.id,
        name: typeof d.name === 'string' ? d.name : emp.name,
        dept: d.dept,
        post: d.post,
        mode: (d.mode as SalaryMode) ?? emp.mode,
        base: d.base !== undefined ? Number(d.base) || 0 : emp.base,
        dayRate: d.dayRate !== undefined ? Number(d.dayRate) || 0 : emp.dayRate,
        status: d.status === '已离职' ? '已离职' : d.status === '在职' ? '在职' : emp.status
      })
      setData(next)
      setEmpDraft((prev) => {
        const next2 = { ...prev }
        delete next2[emp.id]
        return next2
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const addEmployee = async (): Promise<void> => {
    const d = empDraft[NEW_KEY] ?? {}
    const name = (d.name ?? '').trim()
    if (!name) {
      setEmpDraft((prev) => {
        const next = { ...prev }
        delete next[NEW_KEY]
        return next
      })
      setAdding(false)
      return
    }
    if (employees.some((e) => e.name === name)) {
      const go = window.confirm(
        `已经有一个叫「${name}」的人了。\n\n真是两个同名员工就点「确定」继续；点「取消」回去改名。`
      )
      if (!go) return
    }
    setBusy(true)
    try {
      const next = await window.salaryApi.saveEmployee({
        name,
        dept: d.dept ?? '',
        post: d.post ?? '',
        mode: (d.mode as SalaryMode) ?? '月薪制',
        base: Number(d.base) || 0,
        dayRate: Number(d.dayRate) || 0,
        status: '在职'
      })
      setData(next)
      setEmpDraft((prev) => {
        const next2 = { ...prev }
        delete next2[NEW_KEY]
        return next2
      })
      setAdding(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const removeEmployee = async (emp: Employee): Promise<void> => {
    if (!window.confirm(`删掉「${emp.name}」的整条档案和这 12 个月的登记？\n\n删了就只能重新录。`)) return
    setBusy(true)
    try {
      const next = await window.salaryApi.deleteEmployee(emp.id)
      setData(next)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const commitParams = async (patch: Partial<SalaryParams>): Promise<void> => {
    setBusy(true)
    try {
      const next = await window.salaryApi.saveParams(patch)
      setData(next)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const newRow = empDraft[NEW_KEY] ?? {}

  return (
    <div className="pur-page sl-page">
      <div className="ent-head">
        <div>
          <h2>薪酬</h2>
          <p className="ent-sub">
            上面填档案，下面填天数，钱自动算。月薪制填公休天数、日薪制填出勤天数、固定月薪填 1，留空＝当月没数据、不进合计。
          </p>
        </div>
        <div className="ent-actions sl-params">
          <label>
            月计薪
            <input
              className="book-month sl-param-in"
              defaultValue={String(params.dayStd)}
              onBlur={(e) => {
                const v = Number(e.target.value)
                if (v > 0 && v !== params.dayStd) void commitParams({ dayStd: v })
              }}
            />
            天
          </label>
          <label>
            标准公休
            <input
              className="book-month sl-param-in"
              defaultValue={String(params.restStd)}
              onBlur={(e) => {
                const v = Number(e.target.value)
                if (Number.isFinite(v) && v >= 0 && v !== params.restStd) void commitParams({ restStd: v })
              }}
            />
            天
          </label>
          <input
            className="book-month"
            placeholder="搜姓名 / 岗位"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
      </div>

      {error && <div className="chat-warn">⚠ {error}</div>}

      <div className="kb-stats">
        <div className="pur-stat">
          <span>{nowMonth.slice(5)} 月应发</span>
          <strong className={stats.monthNow === null ? 'sl-dim' : ''}>{money(stats.monthNow)}</strong>
          <em>
            已登记 {stats.monthFilled} / {employees.length} 人
          </em>
        </div>
        <div className="pur-stat">
          <span>{nowMonth.slice(5)} 月已发</span>
          <strong>{money(paidStat.mo)}</strong>
          <em>
            {paidStat.td > 0 ? `今天 ${money(paidStat.td)} · ` : ''}
            {paidStat.n} 笔
          </em>
        </div>
        <div className="pur-stat">
          <span>今年累计应发</span>
          <strong>{money(stats.year)}</strong>
          <em>
            1–12 月累加 · 在册 {stats.active} 人
          </em>
        </div>
        <div className="pur-stat">
          <span>今年累计已发</span>
          <strong>{money(paidTotal)}</strong>
          <em>还欠 {money(owed)}</em>
        </div>
      </div>

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>员工档案</h3>
          <span className="sl-sec-hint">改完点别处就存下，不用找保存按钮</span>
          {!adding && (
            <button className="sl-add" onClick={() => setAdding(true)}>
              ＋ 加员工
            </button>
          )}
        </div>
        <div className="ent-table-wrap sl-arch-wrap">
          <table className="ent-table kb-table sl-arch">
            <thead>
              <tr>
                <th className="sl-c-name">姓名</th>
                <th className="sl-c-mode">计薪方式</th>
                <th className="sl-c-money">基本工资</th>
                <th className="sl-c-money">日薪标准</th>
                <th className="sl-c-st">状态</th>
                <th className="sl-c-amt">今年应发</th>
                <th className="sl-c-amt">已发</th>
                <th className="sl-c-amt">还欠</th>
                <th className="sl-c-op" />
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && !adding && (
                <tr>
                  <td colSpan={9} className="pur-empty">
                    还没有人，点右上「＋ 加员工」。
                  </td>
                </tr>
              )}
              {shown.map((e) => {
                const due = calcYear(e, params)
                const paid = payByPerson.map.get(e.name) ?? 0
                const owe = due === null ? null : due - paid
                return (
                  <tr key={e.id}>
                  <td>
                    <input
                      className="sl-in sl-in-name"
                      value={archOf(e, 'name')}
                      onChange={(ev) => setArch(e.id, 'name', ev.target.value)}
                      onBlur={() => void commitEmployee(e)}
                    />
                  </td>
                  <td>
                    <select
                      className="sl-in sl-in-sel"
                      value={archOf(e, 'mode')}
                      onChange={(ev) => {
                        setArch(e.id, 'mode', ev.target.value)
                        void window.salaryApi
                          .saveEmployee({ id: e.id, name: e.name, mode: ev.target.value as SalaryMode })
                          .then(setData)
                          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                      }}
                    >
                      {SALARY_MODES.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      className="sl-in sl-in-money"
                      value={archOf(e, 'base')}
                      onChange={(ev) => setArch(e.id, 'base', ev.target.value)}
                      onBlur={() => void commitEmployee(e)}
                      disabled={e.mode === '日薪制'}
                      placeholder={e.mode === '日薪制' ? '按天算' : '0'}
                    />
                  </td>
                  <td>
                    <input
                      className="sl-in sl-in-money"
                      value={archOf(e, 'dayRate')}
                      onChange={(ev) => setArch(e.id, 'dayRate', ev.target.value)}
                      onBlur={() => void commitEmployee(e)}
                      disabled={e.mode !== '日薪制'}
                      placeholder={e.mode === '日薪制' ? '0' : '按月算'}
                    />
                  </td>
                  <td>
                    <select
                      className="sl-in sl-in-sel"
                      value={archOf(e, 'status')}
                      onChange={(ev) => {
                        setArch(e.id, 'status', ev.target.value)
                        void window.salaryApi
                          .saveEmployee({
                            id: e.id,
                            name: e.name,
                            status: ev.target.value === '已离职' ? '已离职' : '在职'
                          })
                          .then(setData)
                          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
                      }}
                    >
                      <option value="在职">在职</option>
                      <option value="已离职">已离职</option>
                    </select>
                  </td>
                  <td className="sl-num">{money(due)}</td>
                  <td className="sl-num">
                    {paid > 0 ? num(paid) : <span className="sl-dim">—</span>}
                  </td>
                  <td className={`sl-num${owe !== null && owe > 0 ? ' sl-owe-pos' : ''}`}>
                    {money(owe)}
                  </td>
                  <td className="sl-op">
                    <button className="sl-del" title="删掉这个人" onClick={() => void removeEmployee(e)}>
                      ×
                    </button>
                  </td>
                </tr>
                )
              })}
              {adding && (
                <tr className="sl-new-row">
                  <td>
                    <input
                      className="sl-in sl-in-name"
                      autoFocus
                      placeholder="姓名"
                      value={newRow.name ?? ''}
                      onChange={(ev) => setArch(NEW_KEY, 'name', ev.target.value)}
                    />
                  </td>
                  <td>
                    <select
                      className="sl-in sl-in-sel"
                      value={newRow.mode ?? '月薪制'}
                      onChange={(ev) => setArch(NEW_KEY, 'mode', ev.target.value)}
                    >
                      {SALARY_MODES.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      className="sl-in sl-in-money"
                      placeholder="月薪"
                      value={newRow.base ?? ''}
                      onChange={(ev) => setArch(NEW_KEY, 'base', ev.target.value)}
                    />
                  </td>
                  <td>
                    <input
                      className="sl-in sl-in-money"
                      placeholder="日薪"
                      value={newRow.dayRate ?? ''}
                      onChange={(ev) => setArch(NEW_KEY, 'dayRate', ev.target.value)}
                    />
                  </td>
                  <td>在职</td>
                  <td className="sl-num sl-dim">—</td>
                  <td className="sl-num sl-dim">—</td>
                  <td className="sl-num sl-dim">—</td>
                  <td className="sl-op">
                    <button className="sl-ok" onClick={() => void addEmployee()}>
                      存
                    </button>
                    <button
                      className="sl-del"
                      onClick={() => {
                        setAdding(false)
                        setEmpDraft((prev) => {
                          const next = { ...prev }
                          delete next[NEW_KEY]
                          return next
                        })
                      }}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>月度应发</h3>
          <span className="sl-sec-hint">
            格子上半是登记天数（可改），下半是算出来的钱。鼠标停在格子上能看算式。
          </span>
          {busy && <span className="sl-saving">存盘中…</span>}
        </div>
        <div className="ent-table-wrap sl-month-wrap">
          <table className="ent-table kb-table sl-month">
            <thead>
              <tr>
                <th className="sl-m-name">姓名</th>
                {MONTH_LABELS.map((m, i) => (
                  <th key={m} className={i === monthIndex ? 'sl-m-cur' : ''}>
                    {m}
                  </th>
                ))}
                <th className="sl-m-total">全年合计</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr>
                  <td colSpan={14} className="pur-empty">
                    没有匹配的人。
                  </td>
                </tr>
              )}
              {shown.map((e) => (
                <tr key={e.id}>
                  <td className="sl-m-name">
                    <span className="sl-nm">{e.name}</span>
                  </td>
                  {MONTH_LABELS.map((_, i) => {
                    const v = calcMonth(e, dutyOf(e, i), params)
                    const empty = normDuty(dutyOf(e, i)) === null
                    return (
                      <td key={i} className={`sl-cell${empty ? ' sl-cell-empty' : ''}`} title={explain(e, i, params)}>
                        <input
                          className="sl-duty"
                          value={dutyOf(e, i)}
                          placeholder="—"
                          onChange={(ev) => {
                            const k = `${e.id}-${i}`
                            setDutyDraft((prev) => ({ ...prev, [k]: ev.target.value }))
                          }}
                          onBlur={() => void commitDuty(e, i)}
                        />
                        <span className={`sl-amt${v === 0 && !empty ? ' sl-amt-warn' : ''}`}>
                          {v === null ? '' : num(v)}
                        </span>
                      </td>
                    )
                  })}
                  <td className="sl-m-total">{money(calcYear(e, params))}</td>
                </tr>
              ))}
            </tbody>
            {shown.length > 0 && (
              <tfoot>
                <tr>
                  <td className="pur-foot-label">合计（{shown.length} 人）</td>
                  {MONTH_LABELS.map((_, i) => {
                    const t = monthTotal(shown, i, params)
                    return (
                      <td key={i} className={`sl-cell sl-cell-total${i === monthIndex ? ' sl-m-cur' : ''}`}>
                        <span className="sl-amt-lg">{t === null ? '—' : num(t)}</span>
                      </td>
                    )
                  })}
                  <td className="sl-m-total">{money(yearTotal(shown, params))}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      <section className="sl-sec">
        <div className="sl-sec-h">
          <h3>发放记录</h3>
          <span className="sl-sec-hint">
            就是账本里「工资」科目的流水，跟消耗成本页读的是同一份，哪边记都能看见
          </span>
          <button className="sl-add" onClick={() => setPayOpen(true)}>
            ＋ 记一笔发放
          </button>
        </div>

        <div className="sl-pay-sum">
          <div>
            <span>全年应发</span>
            <strong>{money(stats.year)}</strong>
          </div>
          <div>
            <span>已发出去</span>
            <strong>{money(paidTotal)}</strong>
          </div>
          <div>
            <span>还欠着</span>
            <strong className={owed !== null && owed > 0 ? 'sl-owed' : ''}>{money(owed)}</strong>
          </div>
        </div>

        <h4 className="sl-sub-h">
          谁还欠多少
          <em>应发减已发，名字对不上的钱不算在任何人头上</em>
        </h4>
        <div className="ent-table-wrap sl-owe-wrap">
          <table className="ent-table kb-table sl-owe-tb">
            <thead>
              <tr>
                <th className="sl-o-name">姓名</th>
                <th className="sl-o-amt">全年应发</th>
                <th className="sl-o-amt">已发</th>
                <th className="sl-o-amt">还欠</th>
              </tr>
            </thead>
            <tbody>
              {employees.length === 0 && (
                <tr>
                  <td colSpan={4} className="pur-empty">
                    档案里还没有人。
                  </td>
                </tr>
              )}
              {employees.map((e) => {
                const due = calcYear(e, params)
                const paid = payByPerson.map.get(e.name) ?? 0
                const owe = due === null ? null : due - paid
                return (
                  <tr key={e.id}>
                    <td>
                      {e.name}
                      {e.status === '已离职' && <span className="sl-dim"> · 已离职</span>}
                    </td>
                    <td className="sl-num">{money(due)}</td>
                    <td className="sl-num">{paid > 0 ? num(paid) : <span className="sl-dim">—</span>}</td>
                    <td className={`sl-num${owe !== null && owe > 0 ? ' sl-owe-pos' : ''}`}>
                      {money(owe)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {payByPerson.stray > 0 && (
          <div className="sl-stray">
            ⚠ 另有 {money(payByPerson.stray)}{' '}
            的发放记在档案里没有的名字上，没算进上面这些人。改发放记录的姓名，或者在档案里补上这个人。
          </div>
        )}

        <div className="ent-table-wrap sl-pay-wrap">
          <table className="ent-table kb-table sl-pay-tb">
            <thead>
              <tr>
                <th className="sl-p-date">日期</th>
                <th className="sl-p-name">姓名</th>
                <th className="sl-p-amt">金额</th>
                <th>备注</th>
                <th className="sl-p-op" />
              </tr>
            </thead>
            <tbody>
              {pays.length === 0 && (
                <tr>
                  <td colSpan={5} className="pur-empty">
                    还没发过工资。点右上「记一笔发放」，或者在消耗成本页记一笔「工资」，都会出现在这里。
                  </td>
                </tr>
              )}
              {pays.map((p) => (
                <tr key={p.id}>
                  <td>{p.date}</td>
                  <td>{p.supplier}</td>
                  <td className="sl-num">{num(paidOf(p))}</td>
                  <td>{p.note || <span className="sl-dim">—</span>}</td>
                  <td className="sl-op">
                    <button className="sl-del" title="删掉这条" onClick={() => void delPay(p)}>
                      ×
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
            {pays.length > 0 && (
              <tfoot>
                <tr>
                  <td className="pur-foot-label" colSpan={2}>
                    合计（{pays.length} 笔）
                  </td>
                  <td className="sl-num sl-amt-lg">{num(paidTotal)}</td>
                  <td colSpan={2} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      <div className="book-note">
        月薪制：应发 ＝ 基本工资 ＋（{params.restStd} − 当月公休）× 基本工资 ÷ {params.dayStd}，四舍五入到元。日薪制：应发 ＝
        日薪 × 出勤。固定月薪：登记了就发全额。哪个月没登记就留空，按「当月没数据」处理，不当 0 元算。
      </div>

      {payOpen && (
        <div className="sd-mask" onMouseDown={(e) => e.target === e.currentTarget && setPayOpen(false)}>
          <div className="sd-box" role="dialog" aria-modal="true">
            <div className="sd-head">
              <div>
                <div className="sd-title">记一笔发放</div>
                <div className="sd-sub">存下就进账本，消耗成本的「工资」和账本整月表会同时看到</div>
              </div>
              <button className="sd-x" onClick={() => setPayOpen(false)}>
                ×
              </button>
            </div>
            <div className="sd-body">
              <div className="sd-grid2">
                <label className="sd-f">
                  <span>日期</span>
                  <input
                    type="date"
                    value={payForm.date}
                    onChange={(e) => setPayForm({ ...payForm, date: e.target.value })}
                  />
                </label>
                <label className="sd-f">
                  <span>发给谁</span>
                  <input
                    list="sl-emp-names"
                    placeholder="选人或手打"
                    value={payForm.name}
                    onChange={(e) => setPayForm({ ...payForm, name: e.target.value })}
                  />
                  <datalist id="sl-emp-names">
                    {employees.map((e) => (
                      <option key={e.id} value={e.name} />
                    ))}
                  </datalist>
                </label>
                <label className="sd-f">
                  <span>金额</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0"
                    value={payForm.amount}
                    onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })}
                  />
                </label>
                <label className="sd-f">
                  <span>备注</span>
                  <input
                    placeholder="比如「11 月工资」"
                    value={payForm.note}
                    onChange={(e) => setPayForm({ ...payForm, note: e.target.value })}
                  />
                </label>
              </div>
            </div>
            <div className="sd-foot">
              <button className="btn btn-ghost" onClick={() => setPayOpen(false)} disabled={paySaving}>
                取消
              </button>
              <button className="btn" onClick={() => void savePay()} disabled={paySaving}>
                {paySaving ? '存盘中…' : '存下这笔'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}