import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  Money3,
  OpeningBalance,
  PayKind,
  PurchaseAppend,
  PurchaseItem,
  SalesDay,
  SalesInput
} from '../../main/services/ledger.service'
import { evaluate, round2 } from '../src/utils/calc'
import { parseFlow } from '../src/utils/flow-parse'

type FieldKey =
  | 'dining'
  | 'lodging'
  | 'banquet'
  | 'discount'
  | 'hospitality'
  | 'iw'
  | 'ia'
  | 'ic'
  | 'ow'
  | 'oa'
  | 'oc'

type Fields = Record<FieldKey, string>

const BLANK: Fields = {
  dining: '',
  lodging: '',
  banquet: '',
  discount: '',
  hospitality: '',
  iw: '',
  ia: '',
  ic: '',
  ow: '',
  oa: '',
  oc: ''
}

const REV_FIELDS: Array<{ key: FieldKey; label: string }> = [
  { key: 'dining', label: '餐饮' },
  { key: 'lodging', label: '住宿' },
  { key: 'banquet', label: '婚宴大厅' }
]

const RECORD_FIELDS: Array<{ key: FieldKey; label: string }> = [
  { key: 'discount', label: '优惠/赠送/抹零' },
  { key: 'hospitality', label: '宴请/招待' }
]

const ACCOUNTS: Array<{
  name: string
  inK: FieldKey
  outK: FieldKey
  balK: keyof Money3
}> = [
  { name: '微信', inK: 'iw', outK: 'ow', balK: 'wechat' },
  { name: '支付宝', inK: 'ia', outK: 'oa', balK: 'alipay' },
  { name: '现金', inK: 'ic', outK: 'oc', balK: 'cash' }
]

const OUT_KEYS: FieldKey[] = ['ow', 'oa', 'oc']

/** 支出项目在账里查不到时的处理方式 */
type Decision = 'supplier' | 'cost' | 'none'

interface AskRow {
  raw: string
  name: string
  amount: number
  account: string
  decision: Decision
}

function money(n: number): string {
  const neg = n < 0
  const s = Math.abs(n).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })
  return `${neg ? '-' : ''}¥${s}`
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function toNum(s: string): number | null {
  const t = (s ?? '').trim()
  if (t === '') return 0
  const v = evaluate(t)
  return v === null ? null : round2(v)
}

function numStr(n: number): string {
  if (!Number.isFinite(n) || n === 0) return ''
  return String(round2(n))
}

function outStr(n: number): string {
  return n === 0 ? '' : String(round2(n))
}

function fieldsOf(s: SalesDay | undefined): Fields {
  if (!s) return { ...BLANK }
  return {
    dining: numStr(s.dining),
    lodging: numStr(s.lodging),
    banquet: numStr(s.banquet),
    discount: numStr(s.discount),
    hospitality: numStr(s.hospitality),
    iw: numStr(s.inflow.wechat),
    ia: numStr(s.inflow.alipay),
    ic: numStr(s.inflow.cash),
    ow: outStr(s.outflow.wechat),
    oa: outStr(s.outflow.alipay),
    oc: outStr(s.outflow.cash)
  }
}

function prevBalanceOf(sales: SalesDay[], date: string): Money3 {
  const before = sales
    .filter((s) => s.date < date)
    .sort((a, b) => (a.date < b.date ? 1 : -1))[0]
  return before
    ? { wechat: before.balance.wechat, alipay: before.balance.alipay, cash: before.balance.cash }
    : { wechat: 0, alipay: 0, cash: 0 }
}

export default function EntryWorkspace() {
  const [sales, setSales] = useState<SalesDay[]>([])
  const [purchases, setPurchases] = useState<PurchaseItem[]>([])
  const [openings, setOpenings] = useState<OpeningBalance[]>([])
  const [date, setDate] = useState(todayStr())
  const [fields, setFields] = useState<Fields>({ ...BLANK })
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({})
  const [saving, setSaving] = useState(false)
  const [tip, setTip] = useState('')
  const [success, setSuccess] = useState('')
  const [askRows, setAskRows] = useState<AskRow[]>([])
  const [askResolve, setAskResolve] = useState<((rows: AskRow[]) => void) | null>(null)

  const byDate = useMemo(() => new Map(sales.map((s) => [s.date, s])), [sales])
  const existing = byDate.get(date)
  const prev = useMemo(() => prevBalanceOf(sales, date), [sales, date])

  /** 供货商名 → 它平时记的品类，用来给支出归口 */
  const supplierKind = useMemo(() => {
    const map = new Map<string, PayKind>()
    for (const p of purchases) {
      if (p.kind === '消耗' || p.kind === '工资') continue
      map.set(p.supplier, p.kind)
    }
    for (const o of openings) {
      if (o.kind === '消耗' || o.kind === '工资') continue
      map.set(o.supplier, o.kind)
    }
    return map
  }, [purchases, openings])

  const costNames = useMemo(
    () => new Set(purchases.filter((p) => p.kind === '消耗').map((p) => p.supplier)),
    [purchases]
  )

  const wageNames = useMemo(
    () => new Set(purchases.filter((p) => p.kind === '工资').map((p) => p.supplier)),
    [purchases]
  )

  const load = useCallback(async () => {
    const d = await window.ledgerApi.get()
    setSales(d.sales)
    setPurchases(d.purchases)
    setOpenings(d.openings)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const loadForDate = useCallback(
    (d: string) => {
      setDate(d)
      setFields(fieldsOf(byDate.get(d)))
      setErrors({})
      setTip('')
      setSuccess('')
    },
    [byDate]
  )

  const set = (k: FieldKey, v: string) => {
    setFields((f) => ({ ...f, [k]: v }))
    setTip('')
    setSuccess('')
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }))
  }

  const preview = useMemo(() => {
    return ACCOUNTS.map((a) => {
      const inflow = toNum(fields[a.inK])
      const outflow = parseFlow(fields[a.outK]).amount
      const base = prev[a.balK]
      const ok = inflow !== null && outflow !== null
      const bal = ok ? round2(base + (inflow ?? 0) - (outflow ?? 0)) : null
      const outItem = parseFlow(fields[a.outK])
      return { ...a, inflow, outflow, base, bal, outName: outItem.name }
    })
  }, [fields, prev])

  const revenueTotal = useMemo(() => {
    const parts = REV_FIELDS.map((f) => toNum(fields[f.key]))
    if (parts.some((v) => v === null)) return null
    const sum = parts.reduce<number>((n, v) => n + (v as number), 0)
    return round2(sum)
  }, [fields])

  /** 弹出「这笔归哪」，等用户选 */
  const askUser = (rows: AskRow[]): Promise<AskRow[]> => {
    return new Promise((resolve) => {
      setAskRows(rows)
      setAskResolve(() => resolve)
    })
  }

  const doSave = async () => {
    const next: Partial<Record<FieldKey, string>> = {}
    const nums: Record<FieldKey, number> = {} as Record<FieldKey, number>

    for (const k of Object.keys(fields) as FieldKey[]) {
      if (OUT_KEYS.includes(k)) {
        const f = parseFlow(fields[k])
        if (f.amount === null) {
          next[k] = '这格算不出来，检查一下（写「数字」或「项目名+数字」）'
          nums[k] = 0
        } else {
          nums[k] = f.amount
        }
        continue
      }
      const v = toNum(fields[k])
      if (v === null) {
        next[k] = '这格算不出来，检查一下算式'
        nums[k] = 0
      } else {
        nums[k] = v
      }
    }

    if (Object.keys(next).length > 0) {
      setErrors(next)
      setTip('有几格算不出来，先改一下再存。')
      return
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setTip('日期没选对，重新选一个。')
      return
    }

    // 支出里带了项目名的，先归口
    const named: AskRow[] = []
    for (const a of ACCOUNTS) {
      const f = parseFlow(fields[a.outK])
      if (!f.name) continue
      if (f.amount === null || f.amount === 0) continue
      named.push({ raw: f.raw, name: f.name, amount: f.amount, account: a.name, decision: 'supplier' })
    }

    const appends: PurchaseAppend[] = []
    const unknown: AskRow[] = []
    for (const n of named) {
      const k = supplierKind.get(n.name)
      if (k) {
        appends.push({ date, kind: k, supplier: n.name, settle: n.amount })
        continue
      }
      if (costNames.has(n.name)) {
        appends.push({ date, kind: '消耗', supplier: n.name, settle: n.amount })
        continue
      }
      if (wageNames.has(n.name)) {
        appends.push({ date, kind: '工资', supplier: n.name, settle: n.amount })
        continue
      }
      unknown.push(n)
    }

    let picked: AskRow[] = []
    if (unknown.length > 0) {
      picked = await askUser(unknown)
      for (const p of picked) {
        if (p.decision === 'supplier') {
          appends.push({ date, kind: '食材', supplier: p.name, settle: p.amount })
        } else if (p.decision === 'cost') {
          appends.push({ date, kind: '消耗', supplier: p.name, settle: p.amount })
        }
      }
    }

    const bal = {
      wechat: round2(prev.wechat + nums.iw - nums.ow),
      alipay: round2(prev.alipay + nums.ia - nums.oa),
      cash: round2(prev.cash + nums.ic - nums.oc)
    }

    const input: SalesInput = {
      date,
      dining: nums.dining,
      lodging: nums.lodging,
      banquet: nums.banquet,
      discount: nums.discount,
      hospitality: nums.hospitality,
      feeOther: existing?.feeOther ?? 0,
      inflow: { wechat: nums.iw, alipay: nums.ia, cash: nums.ic },
      outflow: { wechat: nums.ow, alipay: nums.oa, cash: nums.oc },
      balance: bal
    }

    setSaving(true)
    setTip('')
    setSuccess('')
    try {
      const r = await window.ledgerApi.saveSales([input])
      if (!r.saved) {
        setTip('没存进去，再试一次。')
        return
      }

      let syncText = ''
      if (appends.length > 0) {
        const rows = await window.ledgerApi.appendPurchases(appends)
        syncText = `同步到${rows.map((x) => `${x.kind}·${x.supplier} 结算 ${money(x.settle)}`).join('、')}。`
      }

      let tail = ''
      try {
        const wb = await window.ledgerApi.runWriteback([date])
        if (wb.ok) {
          tail = `已写回 Excel（${wb.rows ?? 0} 行）`
          if (wb.backup) tail += `，备份在 ${wb.backup}`
          if (wb.missing && wb.missing.length > 0) {
            tail += `；表格里没找到 ${wb.missing.join('、')}`
          }
        } else if (wb.error) {
          tail = `账本已存，但写回 Excel 没成：${wb.error}`
        }
      } catch (e) {
        tail = `账本已存，写回 Excel 报错：${e instanceof Error ? e.message : String(e)}`
      }

      setSuccess(`${date} 已记进账本。${syncText}${tail}`)
      await load()
    } catch (e) {
      setTip(`保存失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSaving(false)
    }
  }

  const answerAsk = (rows: AskRow[]) => {
    if (askResolve) askResolve(rows)
    setAskResolve(null)
    setAskRows([])
  }

  return (
    <div className="ew-page">
      <div className="ew-head">
        <div>
          <h2>录入</h2>
          <p className="ent-sub">
            一天一档。支出格可以直接写「李强100」或「电费300」，保存时自动同步到供货商账和账本 Excel。
          </p>
        </div>
        <div className="sd-row">
          <label className="sd-date">
            <span>日期</span>
            <input type="date" value={date} onChange={(e) => loadForDate(e.target.value)} />
          </label>
          <div className="sd-revline">
            <span>营业收入合计</span>
            <b>{revenueTotal === null ? '—' : money(revenueTotal)}</b>
          </div>
        </div>
      </div>

      <div className="ew-body">
        <div className="sd-card">
          <div className="sd-card-title">营业收入</div>
          <div className="sd-grid3">
            {REV_FIELDS.map((f) => (
              <label key={f.key} className="sd-f">
                <span>{f.label}</span>
                <input
                  value={fields[f.key]}
                  placeholder="0"
                  className={errors[f.key] ? 'bad' : ''}
                  onChange={(e) => set(f.key, e.target.value)}
                />
              </label>
            ))}
          </div>
        </div>

        <div className="sd-card">
          <div className="sd-card-title">资金流水（进账填数字，支出可写「项目名+金额」）</div>
          <div className="sd-flow-head">
            <span />
            <span>进账</span>
            <span>支出</span>
            <span>余额</span>
          </div>
          {preview.map((a) => (
            <div className="sd-flow-row" key={a.name}>
              <span className="sd-acc">{a.name}</span>
              <input
                value={fields[a.inK]}
                placeholder="0"
                className={errors[a.inK] ? 'bad' : ''}
                onChange={(e) => set(a.inK, e.target.value)}
              />
              <input
                value={fields[a.outK]}
                placeholder="100 或 李强100"
                className={errors[a.outK] ? 'bad' : ''}
                onChange={(e) => set(a.outK, e.target.value)}
              />
              <b className={a.bal !== null && a.bal < 0 ? 'sd-neg' : ''}>
                {a.bal === null ? '—' : money(a.bal)}
              </b>
            </div>
          ))}
          <div className="sd-flow-note">
            余额 = 上一天余额 + 今天进账 − 今天支出。上一天余额：微信 {money(prev.wechat)}、支付宝{' '}
            {money(prev.alipay)}、现金 {money(prev.cash)}。
            {preview.some((a) => a.outName) && (
              <>
                <br />
                已识别支出项目：
                {preview
                  .filter((a) => a.outName)
                  .map((a) => `${a.name} ${a.outName} ${money(a.outflow ?? 0)}`)
                  .join('；')}
              </>
            )}
          </div>
        </div>

        <div className="sd-card">
          <div className="sd-card-title">记录项（不算营收，单独记）</div>
          <div className="sd-grid2">
            {RECORD_FIELDS.map((f) => (
              <label key={f.key} className="sd-f">
                <span>{f.label}</span>
                <input
                  value={fields[f.key]}
                  placeholder="0"
                  className={errors[f.key] ? 'bad' : ''}
                  onChange={(e) => set(f.key, e.target.value)}
                />
              </label>
            ))}
          </div>
        </div>

        {existing && (
          <div className="sd-old">
            这一天原来记的余额：微信 {money(existing.balance.wechat)}、支付宝{' '}
            {money(existing.balance.alipay)}、现金 {money(existing.balance.cash)}。保存后按上面的收支重算。
          </div>
        )}

        {tip && <div className="sd-tip">{tip}</div>}
        {success && <div className="sd-done">{success}</div>}
      </div>

      <div className="ew-acts">
        <button className="btn" onClick={() => void doSave()} disabled={saving}>
          {saving ? '保存中…' : '保存并写回账本'}
        </button>
        <span className="ew-hint">同一天再存一次是覆盖更新，不是叠加。</span>
      </div>

      {askRows.length > 0 && (
        <div className="sd-mask">
          <div className="sd-box ask-box">
            <div className="sd-head">
              <div>
                <div className="sd-title">这几笔没对上，你说怎么记</div>
                <div className="sd-sub">账里查不到这个名字，选一个归口，或者只记支出不进账</div>
              </div>
            </div>
            <div className="sd-body">
              {askRows.map((r, i) => (
                <div className="ask-row" key={`${r.raw}-${i}`}>
                  <div className="ask-name">
                    <b>{r.name}</b>
                    <span>
                      {r.account} · {money(r.amount)} · 原话「{r.raw}」
                    </span>
                  </div>
                  <div className="ask-opts">
                    {(
                      [
                        ['supplier', '记为供货商结算'],
                        ['cost', '记为消耗成本'],
                        ['none', '只记支出']
                      ] as Array<[Decision, string]>
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        className={`ask-opt${r.decision === val ? ' on' : ''}`}
                        onClick={() =>
                          setAskRows((rows) =>
                            rows.map((x, j) => (j === i ? { ...x, decision: val } : x))
                          )
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <div className="sd-foot">
              <button className="btn btn-ghost" onClick={() => answerAsk(askRows.map((r) => ({ ...r, decision: 'none' })))}>
                都只记支出
              </button>
              <button className="btn" onClick={() => answerAsk(askRows)}>
                就这样记
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}