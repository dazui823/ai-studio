import { useEffect, useMemo, useRef, useState } from 'react'
import type { EntryDraft, Money3, SalesDay } from '../../main/services/ledger.service'
import type { WritebackConfig } from '../../main/services/ledger-writeback.service'
import { cellNum, evaluate, round2 } from '../src/utils/calc'
import LedgerPanel from './LedgerPanel'

const WEEK = ['日', '一', '二', '三', '四', '五', '六']

type NumKey = 'iw' | 'ia' | 'ic' | 'ow' | 'oa' | 'oc' | 'bw' | 'ba' | 'bc'
type RevKey = 'dining' | 'lodging' | 'banquet' | 'discount' | 'hospitality'
type AnyKey = NumKey | RevKey

interface Row {
  date: string
  day: number
  week: string
  iw: string
  ia: string
  ic: string
  ow: string
  oa: string
  oc: string
  bw: string
  ba: string
  bc: string
  dining: string
  lodging: string
  banquet: string
  discount: string
  hospitality: string
  existed: boolean
}

const VALUE_KEYS: AnyKey[] = [
  'iw',
  'ia',
  'ic',
  'ow',
  'oa',
  'oc',
  'bw',
  'ba',
  'bc',
  'dining',
  'lodging',
  'banquet',
  'discount',
  'hospitality'
]

const LABEL: Record<AnyKey, string> = {
  iw: '进账微信',
  ia: '进账支付宝',
  ic: '进账现金',
  ow: '支出微信',
  oa: '支出支付宝',
  oc: '支出现金',
  bw: '余额微信',
  ba: '余额支付宝',
  bc: '余额现金',
  dining: '餐饮',
  lodging: '住宿',
  banquet: '婚宴',
  discount: '优惠抹零',
  hospitality: '宴请招待'
}

/** 三个账户：进账列 / 支出列 / 余额列 */
const BAL_COLS: Array<[NumKey, NumKey, NumKey]> = [
  ['iw', 'ow', 'bw'],
  ['ia', 'oa', 'ba'],
  ['ic', 'oc', 'bc']
]

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function todayStr(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function clockStr(d = new Date()): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

function fmtSavedAt(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 0 显示成空，省得满屏 0；浮点噪声裁到分 */
function numStr(n: number): string {
  if (!Number.isFinite(n) || n === 0) return ''
  return String(Math.round(n * 100) / 100)
}

function buildRows(month: string, sales: SalesDay[]): Row[] {
  const [y, m] = month.split('-').map(Number)
  if (!y || !m) return []
  const total = new Date(y, m, 0).getDate()
  const byDate = new Map(sales.map((s) => [s.date, s]))
  const rows: Row[] = []
  for (let d = 1; d <= total; d++) {
    const date = `${month}-${pad2(d)}`
    const s = byDate.get(date)
    rows.push({
      date,
      day: d,
      week: WEEK[new Date(y, m - 1, d).getDay()],
      iw: s ? numStr(s.inflow.wechat) : '',
      ia: s ? numStr(s.inflow.alipay) : '',
      ic: s ? numStr(s.inflow.cash) : '',
      ow: s ? numStr(s.outflow.wechat) : '',
      oa: s ? numStr(s.outflow.alipay) : '',
      oc: s ? numStr(s.outflow.cash) : '',
      bw: s ? numStr(s.balance.wechat) : '',
      ba: s ? numStr(s.balance.alipay) : '',
      bc: s ? numStr(s.balance.cash) : '',
      dining: s ? numStr(s.dining) : '',
      lodging: s ? numStr(s.lodging) : '',
      banquet: s ? numStr(s.banquet) : '',
      discount: s ? numStr(s.discount) : '',
      hospitality: s ? numStr(s.hospitality) : '',
      existed: Boolean(s)
    })
  }
  return rows
}

function hasAny(r: Row): boolean {
  return VALUE_KEYS.some((k) => (r[k] ?? '').trim() !== '')
}

/**
 * 顺着链路推余额：上一行余额 + 本行进 − 本行出。
 * 只填「格子里没数」而且这行确实录了东西的位置，你手填的余额一律不动。
 * autos 记下哪些格子是程序算的，这样你回头改前面的数，它会跟着重算。
 */
function reflow(
  rows: Row[],
  autos: Set<string>,
  start: Money3 | null
): { rows: Row[]; autos: Set<string> } {
  const out = rows.slice()
  const nextAutos = new Set(autos)
  const open: Record<string, number> = {
    bw: start ? start.wechat : 0,
    ba: start ? start.alipay : 0,
    bc: start ? start.cash : 0
  }
  const hasOpen: Record<string, boolean> = {
    bw: Boolean(start),
    ba: Boolean(start),
    bc: Boolean(start)
  }

  for (const [ik, ok, bk] of BAL_COLS) {
    let prev: number | null = hasOpen[bk] ? open[bk] : null
    for (let i = 0; i < out.length; i++) {
      const r = out[i]
      const id = `${r.date}:${bk}`
      const inflow = cellNum(r[ik]) ?? 0
      const outflow = cellNum(r[ok]) ?? 0
      const manual = !nextAutos.has(id)
      const bal = manual ? cellNum(r[bk]) : undefined
      const touched =
        inflow !== 0 ||
        outflow !== 0 ||
        cellNum(r.dining) !== undefined ||
        cellNum(r.lodging) !== undefined ||
        cellNum(r.banquet) !== undefined

      if (bal !== undefined) {
        prev = bal
        continue
      }
      if (prev !== null && touched) {
        const next = round2(prev + inflow - outflow)
        out[i] = { ...r, [bk]: String(next) }
        nextAutos.add(id)
        prev = next
      }
    }
  }
  return { rows: out, autos: nextAutos }
}

/** 余额对不上的地方：date → 各账户的差额 */
type Diff = { w?: number; a?: number; c?: number }

interface DialogState {
  title: string
  lines: string[]
  tone: 'error' | 'warn' | 'info'
  okText: string
  cancelText: string | null
  onOk?: () => void
}

export default function EntryPanel() {
  const [month, setMonth] = useState(todayStr().slice(0, 7))
  const [sales, setSales] = useState<SalesDay[]>([])
  const [rows, setRows] = useState<Row[]>([])
  const [autos, setAutos] = useState<Set<string>>(new Set())
  const [dirty, setDirty] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [cfg, setCfg] = useState<WritebackConfig | null>(null)
  const [showFlow, setShowFlow] = useState(true)
  const [dialog, setDialog] = useState<DialogState | null>(null)

  // 草稿
  const [draft, setDraft] = useState<EntryDraft | null>(null)
  const [draftReady, setDraftReady] = useState(false)
  const [draftAt, setDraftAt] = useState('')
  const [restoreNonce, setRestoreNonce] = useState(0)
  /** 各月月初余额，键是 'YYYY-MM' */
  const [bankOpen, setBankOpen] = useState<Record<string, Money3>>({})
  const [openDraft, setOpenDraft] = useState({ wechat: '', alipay: '', cash: '' })
  const [openMsg, setOpenMsg] = useState('')
  const restoreRef = useRef<EntryDraft | null>(null)
  const hadDirty = useRef(false)

  const load = async () => {
    const data = await window.ledgerApi.get()
    setSales(data.sales)
    setBankOpen(data.bankOpenings ?? {})
    setCfg(await window.ledgerApi.writebackConfig())
  }

  useEffect(() => {
    void load()
  }, [])

  // 切月或刚存完，把该月的期初余额填回输入框
  useEffect(() => {
    const o = bankOpen[month]
    setOpenDraft({
      wechat: o ? String(o.wechat) : '',
      alipay: o ? String(o.alipay) : '',
      cash: o ? String(o.cash) : ''
    })
    setOpenMsg('')
  }, [month, bankOpen])

  // 启动时看有没有上次没保存的草稿
  useEffect(() => {
    void (async () => {
      const d = await window.ledgerApi.loadDraft()
      if (d && Array.isArray(d.rows) && d.rows.length > 0) setDraft(d)
      setDraftReady(true)
    })()
  }, [])

  useEffect(() => {
    const base = buildRows(month, sales)
    const pending = restoreRef.current

    if (pending) {
      restoreRef.current = null
      const dm = new Map(pending.rows.map((r) => [r.date, r]))
      const merged = base.map((b) => {
        const p = dm.get(b.date)
        if (!p) return b
        const next = { ...b }
        for (const k of VALUE_KEYS) {
          const v = p[k]
          if (typeof v === 'string') next[k] = v
        }
        return next
      })
      const dates = new Set<string>()
      merged.forEach((m, i) => {
        if (VALUE_KEYS.some((k) => m[k] !== base[i][k])) dates.add(m.date)
      })
      setRows(merged)
      setDirty(dates)
      setAutos(new Set())
      return
    }

    setRows(base)
    setAutos(new Set())
    setDirty(new Set())
  }, [month, sales, restoreNonce])

  // 有改动就自动存草稿，改完清空就删草稿
  useEffect(() => {
    if (!draftReady) return
    if (dirty.size === 0) {
      // 只有「改过又变干净」（也就是刚保存完）才删草稿，
      // 免得刚启动清空就把上次的草稿抹掉
      if (hadDirty.current) {
        hadDirty.current = false
        void window.ledgerApi.clearDraft()
        setDraftAt('')
      }
      return
    }
    hadDirty.current = true
    const timer = setTimeout(() => {
      const payload: EntryDraft = {
        month,
        savedAt: new Date().toISOString(),
        rows: rows.filter((r) => dirty.has(r.date) || hasAny(r)).map((r) => {
          const o: Record<string, string> = { date: r.date }
          for (const k of VALUE_KEYS) o[k] = r[k]
          return o
        })
      }
      void window.ledgerApi.saveDraft(payload)
      setDraftAt(clockStr())
    }, 700)
    return () => clearTimeout(timer)
  }, [rows, dirty, month, draftReady])

  const existedCount = useMemo(() => rows.filter((r) => r.existed).length, [rows])

  const setCell = (date: string, key: AnyKey, value: string) => {
    setRows((prev) => prev.map((r) => (r.date === date ? { ...r, [key]: value } : r)))
    // 你自己动了余额格，就别让程序再接管它
    if (key === 'bw' || key === 'ba' || key === 'bc') {
      setAutos((prev) => {
        const s = new Set(prev)
        s.delete(`${date}:${key}`)
        return s
      })
    }
    setDirty((prev) => new Set(prev).add(date))
    setMsg('')
  }

  /** 离开格子时把算式算成结果（198+100-5 → 293），并把余额往后顺推一遍 */
  const settle = (date: string, key: AnyKey) => {
    const settled = rows.map((r) => {
      if (r.date !== date) return r
      const raw = r[key]
      if (!raw.trim()) return r
      const v = evaluate(raw)
      if (v === null) {
        const label = `${r.day} 日「${LABEL[key]}」填的是「${raw.trim()}」，这串算不出数`
        setDialog({
          title: '这个格子算什么算不出来',
          lines: [label, '允许填的是数字、+ - * / 和括号，比如 198+100-5。'],
          tone: 'error',
          okText: '知道了',
          cancelText: null
        })
        return r
      }
      const next = String(v)
      return next === raw ? r : { ...r, [key]: next }
    })

    const res = reflow(settled, autos, bankOpen[month] ?? null)
    const changed = new Set(dirty)
    res.rows.forEach((r, i) => {
      if (r !== settled[i]) changed.add(r.date)
    })

    setRows(res.rows)
    setAutos(res.autos)
    if (changed.size !== dirty.size) setDirty(changed)
  }

  /** 余额校验：上日余额 + 今日进 − 今日出，跟填的余额差多少 */
  const diffs = useMemo(() => {
    const out = new Map<string, Diff>()
    const o = bankOpen[month]
    let pw: number | null = o ? o.wechat : null
    let pa: number | null = o ? o.alipay : null
    let pc: number | null = o ? o.cash : null

    for (const r of rows) {
      const iw = cellNum(r.iw) ?? 0
      const ia = cellNum(r.ia) ?? 0
      const ic = cellNum(r.ic) ?? 0
      const ow = cellNum(r.ow) ?? 0
      const oa = cellNum(r.oa) ?? 0
      const oc = cellNum(r.oc) ?? 0
      const bw = cellNum(r.bw)
      const ba = cellNum(r.ba)
      const bc = cellNum(r.bc)

      const d: Diff = {}
      if (pw !== null && bw !== undefined) {
        const delta = bw - (pw + iw - ow)
        if (Math.abs(delta) > 0.01) d.w = round2(delta)
      }
      if (pa !== null && ba !== undefined) {
        const delta = ba - (pa + ia - oa)
        if (Math.abs(delta) > 0.01) d.a = round2(delta)
      }
      if (pc !== null && bc !== undefined) {
        const delta = bc - (pc + ic - oc)
        if (Math.abs(delta) > 0.01) d.c = round2(delta)
      }
      if (d.w !== undefined || d.a !== undefined || d.c !== undefined) out.set(r.date, d)

      if (bw !== undefined) pw = bw
      if (ba !== undefined) pa = ba
      if (bc !== undefined) pc = bc
    }
    return out
  }, [rows, bankOpen, month])

  const shiftMonth = (delta: number) => {
    const [y, m] = month.split('-').map(Number)
    const d = new Date(y, m - 1 + delta, 1)
    setMonth(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}`)
  }

  /** 真正落库 + 写回 Excel */
  /** 存当月期初余额：只当验算起点，不进营收也不进成本 */
  const saveOpen = async () => {
    const w = cellNum(openDraft.wechat) ?? 0
    const a = cellNum(openDraft.alipay) ?? 0
    const c = cellNum(openDraft.cash) ?? 0
    try {
      const next = await window.ledgerApi.saveBankOpening(month, { wechat: w, alipay: a, cash: c })
      setBankOpen(next)
      setOpenMsg(
        `已存 ${month} 月初余额：微信 ${w.toFixed(2)}、支付宝 ${a.toFixed(2)}、现金 ${c.toFixed(2)}`
      )
    } catch (e) {
      setOpenMsg(`保存失败：${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const commit = async () => {
    setSaving(true)
    setMsg('')
    try {
      const settled = reflow(rows, autos, bankOpen[month] ?? null).rows
      const items = settled
        .filter((r) => dirty.has(r.date) || r !== rows.find((x) => x.date === r.date))
        .map((r) => ({
          date: r.date,
          dining: cellNum(r.dining),
          lodging: cellNum(r.lodging),
          banquet: cellNum(r.banquet),
          discount: cellNum(r.discount),
          hospitality: cellNum(r.hospitality),
          inflow: {
            wechat: cellNum(r.iw) ?? 0,
            alipay: cellNum(r.ia) ?? 0,
            cash: cellNum(r.ic) ?? 0
          },
          outflow: {
            wechat: cellNum(r.ow) ?? 0,
            alipay: cellNum(r.oa) ?? 0,
            cash: cellNum(r.oc) ?? 0
          },
          balance: {
            wechat: cellNum(r.bw) ?? 0,
            alipay: cellNum(r.ba) ?? 0,
            cash: cellNum(r.bc) ?? 0
          }
        }))
      const res = await window.ledgerApi.saveSales(items)
      // 3.1-M4b：保存不再顺手改 Excel，纯手动点「写入收入表」
      setDialog({
        title: '账本已存',
        lines: [
          `账本已写入 ${res.saved} 天。`,
          'Excel 这次没动。要同步到收入表，点下面那个「写入收入表」。'
        ],
        tone: 'info',
        okText: '好',
        cancelText: null
      })
      await load()
    } catch (err) {
      setDialog({
        title: '保存失败',
        lines: [err instanceof Error ? err.message : String(err)],
        tone: 'error',
        okText: '知道了',
        cancelText: null
      })
    } finally {
      setSaving(false)
    }
  }

  const onSave = () => {
    if (dirty.size === 0) {
      setMsg('没有改动')
      return
    }

    const hard: string[] = []
    const soft: string[] = []

    for (const r of rows) {
      if (!dirty.has(r.date)) continue
      for (const k of VALUE_KEYS) {
        const raw = (r[k] ?? '').trim()
        if (!raw) continue
        if (evaluate(raw) === null) {
          hard.push(`${r.day} 日「${LABEL[k]}」填的是「${raw}」，这串算不出数`)
        }
      }
    }

    diffs.forEach((d, date) => {
      const day = Number(date.slice(8, 10))
      if (d.w !== undefined) soft.push(`${day} 日 微信余额对不上，差 ${d.w}`)
      if (d.a !== undefined) soft.push(`${day} 日 支付宝余额对不上，差 ${d.a}`)
      if (d.c !== undefined) soft.push(`${day} 日 现金余额对不上，差 ${d.c}`)
    })

    if (hard.length > 0) {
      setDialog({
        title: `有 ${hard.length} 处填的内容算不出数`,
        lines: [...hard, '这些格子如果直接存，会变成 0 或空。先改成数字或算式。'],
        tone: 'error',
        okText: '回去改',
        cancelText: null
      })
      return
    }

    if (soft.length > 0) {
      setDialog({
        title: `有 ${soft.length} 处余额对不上`,
        lines: [
          ...soft,
          '常见原因：有笔转账没登、某天漏填了进账或支出。确认没问题也可以照样保存。'
        ],
        tone: 'warn',
        okText: '照样保存',
        cancelText: '回去核一下',
        onOk: () => {
          setDialog(null)
          void commit()
        }
      })
      return
    }

    void commit()
  }

  const pickFile = async () => {
    const res = await window.ledgerApi.pickWritebackFile()
    if ('canceled' in res) return
    setCfg(res)
    setMsg('已更换要同步的收入表')
  }

  /* 3.1-M4c：写回收入表挪到「导入」页统一管，这页不再留按钮 */

  const doRestore = () => {
    const d = draft
    if (!d) return
    restoreRef.current = d
    setDraft(null)
    if (d.month !== month) setMonth(d.month)
    setRestoreNonce((n) => n + 1)
  }

  const doDiscard = async () => {
    setDraft(null)
    await window.ledgerApi.clearDraft()
  }

  const cell = (r: Row, key: AnyKey, diffKey?: 'w' | 'a' | 'c') => {
    const bad = diffKey ? diffs.get(r.date)?.[diffKey] !== undefined : false
    return (
      <td>
        <input
          className={bad ? 'bad' : ''}
          value={r[key]}
          onChange={(e) => setCell(r.date, key, e.target.value)}
          onBlur={() => settle(r.date, key)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
          placeholder="—"
        />
      </td>
    )
  }

  const diffCount = diffs.size

  return (
    <div className="ent-page">
      <div className="ent-head">
        <div>
          <h2>每日录入</h2>
          <p className="ent-sub">
            一天一行，攒几天一起填也行。格子能直接写算式（如「198+100-5」，离开格子自动算成
            293）。填了进账或支出，余额会顺着上一天自动推出来；你手改过的余额以你为准，跟推算对不上会标红。
          </p>
        </div>
        <div className="ent-actions">
          <button className="btn btn-ghost" onClick={() => shiftMonth(-1)}>
            上月
          </button>
          <span className="ent-month">{month}</span>
          <button className="btn btn-ghost" onClick={() => shiftMonth(1)}>
            下月
          </button>
          <button className="btn btn-ghost" onClick={() => setMonth(todayStr().slice(0, 7))}>
            回到本月
          </button>
        </div>
      </div>

      {draft && (
        <div className="ent-draft">
          <div>
            <strong>发现上次没保存的录入</strong>
            <span>
              {fmtSavedAt(draft.savedAt)} · {draft.month} · {draft.rows.length} 天有内容
            </span>
          </div>
          <div className="ent-draft-acts">
            <button className="btn btn-ghost" onClick={doDiscard}>
              丢弃
            </button>
            <button className="btn" onClick={doRestore}>
              恢复
            </button>
          </div>
        </div>
      )}

      <div className="ent-wb">
        <div className="ent-wb-left">
          <span className={cfg?.incomeFile ? 'ent-dot on' : 'ent-dot off'} />
          <div>
            <strong>收入表 · 纯手动同步</strong>
            <div className="ent-wb-path">
              {cfg?.incomeFile || '还没绑定收入表，先点右边「选择收入表」'}
            </div>
          </div>
        </div>
        <div className="ent-wb-right">
          <button className="btn btn-ghost" onClick={() => setShowFlow((v) => !v)}>
            {showFlow ? '隐藏资金流水' : '显示资金流水'}
          </button>
          <button className="btn btn-ghost" onClick={pickFile}>
            选择收入表
          </button>
          <span className="ledger-dir-note">写回表用页面下方的「跟收入表对一次」</span>
        </div>
      </div>

      <div className="ent-open">
        <div className="ent-open-head">
          <strong>{month} 月初余额</strong>
          <span>填上月最后一天三个账户各剩多少。有了它，当月第一天就能验算，不用等第二天。</span>
        </div>
        <div className="ent-open-acts">
          <label>
            微信
            <input
              inputMode="decimal"
              placeholder="0.00"
              value={openDraft.wechat}
              onChange={(e) => setOpenDraft({ ...openDraft, wechat: e.target.value })}
            />
          </label>
          <label>
            支付宝
            <input
              inputMode="decimal"
              placeholder="0.00"
              value={openDraft.alipay}
              onChange={(e) => setOpenDraft({ ...openDraft, alipay: e.target.value })}
            />
          </label>
          <label>
            现金
            <input
              inputMode="decimal"
              placeholder="0.00"
              value={openDraft.cash}
              onChange={(e) => setOpenDraft({ ...openDraft, cash: e.target.value })}
            />
          </label>
          <button className="btn btn-ghost" onClick={() => void saveOpen()}>
            存起点
          </button>
          {openMsg && <span className="ent-open-msg">{openMsg}</span>}
        </div>
      </div>

      {diffCount > 0 && (
        <div className="ent-warn">
          <strong>{diffCount} 天余额对不上</strong>
          <span>红框那几格是差得最多的，点保存会再列一遍清单。</span>
        </div>
      )}

      <div className="ent-table-wrap">
        <div className="ent-stick-head">
          <table className={`ent-table ent-head-only ${showFlow ? 'full' : 'compact'}`}>
            <colgroup>
              <col style={{ width: 92 }} />
              {(showFlow ? Array(14) : Array(8)).fill(0).map((_, i) => (
                <col key={i} style={{ width: 76 }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th>日期</th>
                {showFlow && <th colSpan={3}>进账</th>}
                {showFlow && <th colSpan={3}>支出</th>}
                <th colSpan={3}>账户余额</th>
                <th colSpan={3}>营业收入</th>
                <th colSpan={2}>记录项</th>
              </tr>
              <tr>
                <th />
                {showFlow && <th>微信</th>}
                {showFlow && <th>支付宝</th>}
                {showFlow && <th>现金</th>}
                {showFlow && <th>微信</th>}
                {showFlow && <th>支付宝</th>}
                {showFlow && <th>现金</th>}
                <th>微信</th>
                <th>支付宝</th>
                <th>现金</th>
                <th>餐饮</th>
                <th>住宿</th>
                <th>婚宴</th>
                <th>优惠抹零</th>
                <th>宴请招待</th>
              </tr>
            </thead>
          </table>
        </div>

        <table className={`ent-table ${showFlow ? 'full' : 'compact'}`}>
          <colgroup>
            <col style={{ width: 92 }} />
            {(showFlow ? Array(14) : Array(8)).fill(0).map((_, i) => (
              <col key={i} style={{ width: 76 }} />
            ))}
          </colgroup>
          <tbody>
            {rows.map((r) => (
              <tr key={r.date} className={r.existed ? 'filled' : ''}>
                <td className="ent-date">
                  {r.day} 日 <em>周{r.week}</em>
                </td>
                {showFlow && cell(r, 'iw')}
                {showFlow && cell(r, 'ia')}
                {showFlow && cell(r, 'ic')}
                {showFlow && cell(r, 'ow')}
                {showFlow && cell(r, 'oa')}
                {showFlow && cell(r, 'oc')}
                {cell(r, 'bw', 'w')}
                {cell(r, 'ba', 'a')}
                {cell(r, 'bc', 'c')}
                {cell(r, 'dining')}
                {cell(r, 'lodging')}
                {cell(r, 'banquet')}
                {cell(r, 'discount')}
                {cell(r, 'hospitality')}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="ent-foot">
        <span className="ent-count">
          本月已录 {existedCount} 天 / {rows.length} 天
          {draftAt && <em className="ent-draftat"> · 草稿自动存于 {draftAt}</em>}
        </span>
        <button className="btn" onClick={onSave} disabled={saving}>
          {saving ? '保存中…' : `保存${dirty.size > 0 ? `（${dirty.size} 天）` : ''}`}
        </button>
      </div>

      {msg && <div className="ent-msg">{msg}</div>}

      <div className="ent-sync">
        <div className="ent-sync-title">跟收入表对一次（可选）</div>
        <LedgerPanel focus="income" />
      </div>

      {dialog && (
        <div className="ent-mask" onClick={() => dialog.cancelText === null && setDialog(null)}>
          <div
            className={`ent-dialog ${dialog.tone}`}
            onClick={(e) => e.stopPropagation()}
          >
            <h3>{dialog.title}</h3>
            <ul>
              {dialog.lines.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
            <div className="ent-dialog-foot">
              {dialog.cancelText !== null && (
                <button className="btn btn-ghost" onClick={() => setDialog(null)}>
                  {dialog.cancelText}
                </button>
              )}
              <button
                className="btn"
                onClick={() => {
                  if (dialog.onOk) dialog.onOk()
                  else setDialog(null)
                }}
              >
                {dialog.okText}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
