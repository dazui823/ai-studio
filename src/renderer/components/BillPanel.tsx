import { useEffect, useMemo, useRef, useState } from 'react'
import type { BillDraft, BillItemDraft } from '../../main/services/bill-recognize.service'
import type { BillCommitResult } from '../../main/services/bill-commit.service'
import type { NameSuggest } from '../../main/services/bill-name.service'
import type { PayKind } from '../../main/services/ledger.service'
import { useUiStore } from '../store/ui.store'
import { SupplierPicker } from './SupplierPicker'
import QRCode from 'qrcode'

/**
 * 单据识别页（3.1-M23/M24）
 *
 * 左边单据照片，右边认出来的结果。所有字段都能改——机器只是把打字变成核对。
 * 核对完勾三处、点确认，一次写进货账 / 报价表 / 库存入库。
 */

const KINDS = ['食材', '酒水', '餐具', '消耗']

interface EditRow {
  key: string
  name: string
  /** 规格，比如 25kg*10袋、40-50。报价表按「品名+单位+规格」成组比价，这格空着就成不了组 */
  spec: string
  qty: string
  unit: string
  price: string
  amount: string
  /** 空串＝跟整单的品类走 */
  kind: string
}

let seq = 0
function nextKey(): string {
  seq += 1
  return `r${seq}`
}

function toEditRow(it: BillItemDraft): EditRow {
  return {
    key: nextKey(),
    name: it.name,
    spec: it.spec,
    qty: it.qty === null ? '' : String(it.qty),
    unit: it.unit,
    price: it.price === null ? '' : String(it.price),
    amount: it.amount === null ? '' : String(it.amount),
    kind: ''
  }
}

function emptyRow(): EditRow {
  return { key: nextKey(), name: '', spec: '', qty: '', unit: '', price: '', amount: '', kind: '' }
}

function num(raw: string): number | null {
  const t = raw.trim()
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

/** 金额空着就按 单价×数量 算；两个数都空就当没这行 */
function rowAmount(r: EditRow): number | null {
  const a = num(r.amount)
  if (a !== null) return a
  const p = num(r.price)
  const q = num(r.qty)
  if (p === null || q === null) return null
  return Math.round(p * q * 100) / 100
}

/** 单价：单据上有就用，没有就用 金额÷数量 */
function rowPrice(r: EditRow): number | null {
  const p = num(r.price)
  if (p !== null && p > 0) return p
  const a = num(r.amount)
  const q = num(r.qty)
  if (a !== null && q !== null && q > 0) return Math.round((a / q) * 100) / 100
  return null
}

function money(n: number): string {
  return n.toFixed(2)
}

const CONF: Record<string, { tone: string; text: string }> = {
  high: { tone: 'ok', text: '机器有把握，扫一眼就能用' },
  medium: { tone: 'warn', text: '有几处没把握，逐行对一下原单' },
  low: { tone: 'bad', text: '认得很勉强，基本当空白表填' }
}

export default function BillPanel() {
  const [path, setPath] = useState('')
  const [preview, setPreview] = useState('')
  const [busy, setBusy] = useState<'idle' | 'reading' | 'recognizing'>('idle')
  const [error, setError] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const [costMs, setCostMs] = useState(0)
  const [conf, setConf] = useState('')
  const [note, setNote] = useState('')

  const [supplier, setSupplier] = useState('')
  const [date, setDate] = useState('')
  const [kind, setKind] = useState('食材')
  const [totalText, setTotalText] = useState('')
  const [rows, setRows] = useState<EditRow[]>([])

  const [toLedger, setToLedger] = useState(true)
  const [toQuote, setToQuote] = useState(true)
  const [toStock, setToStock] = useState(true)
  const [committing, setCommitting] = useState(false)
  const [done, setDone] = useState<BillCommitResult | null>(null)
  /** 这天这家账上已经记了多少（提交前提醒会累加） */
  const [dayTotal, setDayTotal] = useState(0)
  /** 每行品名「像哪个」，key 是 EditRow.key。只用来提示，不自动改 */
  const [suggests, setSuggests] = useState<Record<string, NameSuggest>>({})

  const fileRef = useRef<HTMLInputElement | null>(null)

  /** 手机传上来的单子：App 已经切到本页，这里负责把它读进来 */
  const pendingBill = useUiStore((s) => s.pendingBill)
  const setPendingBill = useUiStore((s) => s.setPendingBill)
  useEffect(() => {
    if (!pendingBill) return
    setPendingBill('')
    void load(pendingBill)
    // load 是组件内的函数声明，只在手机发来新图时触发一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingBill, setPendingBill])

  /** 手机拍照入口：浮层里放二维码，扫码就能在手机上拍 */
  const [showMobile, setShowMobile] = useState(false)
  const [qrData, setQrData] = useState('')
  const [gw, setGw] = useState<{
    running: boolean
    url: string
    ip: string
    port: number
    inbox: string
    error: string
  } | null>(null)

  useEffect(() => {
    if (!showMobile) return
    let alive = true
    void (async () => {
      try {
        const info = await window.mobileApi.info()
        if (!alive) return
        setGw(info)
        if (info.running && info.url) {
          const d = await QRCode.toDataURL(info.url, {
            width: 300,
            margin: 1,
            color: { dark: '#12141a', light: '#ffffff' }
          })
          if (alive) setQrData(d)
        }
      } catch {
        if (alive) setGw(null)
      }
    })()
    return () => {
      alive = false
    }
  }, [showMobile])

  const sumAmount = useMemo(
    () => rows.reduce((acc, r) => acc + (rowAmount(r) ?? 0), 0),
    [rows]
  )
  const total = num(totalText)
  const diff = total === null ? 0 : Math.round((sumAmount - total) * 100) / 100
  const hasResult = rows.length > 0 || supplier !== '' || totalText !== ''

  /** 账本会记这个数：合计填了用合计，没填用明细相加 */
  const goAmount = total === null ? Math.round(sumAmount * 100) / 100 : Math.round(total * 100) / 100
  const quoteCount = rows.filter((r) => r.name.trim() !== '' && (rowPrice(r) ?? 0) > 0).length
  const stockCount = rows.filter((r) => r.name.trim() !== '' && (num(r.qty) ?? 0) > 0).length
  /** 这张单会分成几个品类记账 */
  const kindCount = new Set(
    rows.filter((r) => r.name.trim() !== '').map((r) => r.kind || kind)
  ).size

  useEffect(() => {
    const s = supplier.trim()
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setDayTotal(0)
      return
    }
    let alive = true
    window.ledgerApi
      .get()
      .then((d) => {
        if (!alive) return
        // 不按品类过滤：一张单可能分几个品类，提示要算这家这天的全部
        const sum = d.purchases
          .filter((p) => p.date === date && p.supplier === s)
          .reduce((acc, p) => acc + p.amount, 0)
        setDayTotal(Math.round(sum * 100) / 100)
      })
      .catch(() => {
        /* 查不到就当没有，别挡人干活 */
      })
    return () => {
      alive = false
    }
  }, [date, supplier])

  /**
   * 品名对齐：只查、只提示。
   * 品名一改就重查（延迟 350ms，别每敲一个字都去问一遍）。
   */
  const nameKey = useMemo(() => rows.map((r) => r.name.trim()).join('\u0001'), [rows])
  const rowsRef = useRef(rows)
  rowsRef.current = rows

  useEffect(() => {
    if (!path) return
    const names = nameKey.split('\u0001')
    if (names.every((n) => !n)) {
      setSuggests({})
      return
    }
    let alive = true
    const timer = setTimeout(() => {
      window.billApi
        .suggest(names)
        .then((list) => {
          if (!alive) return
          const map: Record<string, NameSuggest> = {}
          rowsRef.current.forEach((r, i) => {
            if (list[i]) map[r.key] = list[i]
          })
          setSuggests(map)
        })
        .catch(() => {
          /* 查不到就不提示，别挡人干活 */
        })
    }, 350)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [nameKey, path])

  async function load(imagePath: string): Promise<void> {
    setError('')
    setPath(imagePath)
    setBusy('reading')
    try {
      setPreview(await window.billApi.preview(imagePath))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setBusy('idle')
      return
    }

    setBusy('recognizing')
    try {
      const d: BillDraft = await window.billApi.recognize(imagePath)
      setSupplier(d.supplier)
      setDate(d.date)
      setKind(KINDS.includes(d.kind) ? d.kind : '食材')
      setTotalText(d.totalAmount === null ? '' : String(d.totalAmount))
      setRows(d.items.map(toEditRow))
      setConf(d.confidence)
      setNote(d.note)
      setCostMs(d.costMs)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      // 识别失败也要给人一张空白表，能手抄
      setSupplier('')
      setDate('')
      setKind('食材')
      setTotalText('')
      setRows([])
      setConf('')
      setNote('')
      setCostMs(0)
    } finally {
      setBusy('idle')
    }
  }

  async function pick(): Promise<void> {
    const p = await window.billApi.pick()
    if (p) await load(p)
  }

  function onDrop(e: React.DragEvent): void {
    e.preventDefault()
    setDragOver(false)
    const f = e.dataTransfer.files?.[0]
    if (!f) return
    const p = window.billApi.pathOfFile(f)
    if (!p) {
      setError('这张图拿不到路径，换「选一张图」试试')
      return
    }
    void load(p)
  }

  function setCell(key: string, field: keyof EditRow, value: string): void {
    setRows((list) => list.map((r) => (r.key === key ? { ...r, [field]: value } : r)))
  }

  function addRow(): void {
    setRows((list) => [...list, emptyRow()])
  }

  function delRow(key: string): void {
    setRows((list) => list.filter((r) => r.key !== key))
  }

  function reset(): void {
    setPath('')
    setPreview('')
    setError('')
    setSupplier('')
    setDate('')
    setKind('食材')
    setTotalText('')
    setRows([])
    setConf('')
    setNote('')
    setCostMs(0)
    setDone(null)
    setDayTotal(0)
    setToLedger(true)
    setToQuote(true)
    setToStock(true)
  }

  async function commit(): Promise<void> {
    setError('')
    setCommitting(true)
    try {
      const res = await window.billApi.commit({
        supplier: supplier.trim(),
        date,
        kind: kind as PayKind,
        lines: rows.map((r) => ({
          name: r.name,
          spec: r.spec || undefined,
          qty: num(r.qty),
          unit: r.unit,
          price: num(r.price),
          amount: num(r.amount),
          kind: r.kind || undefined
        })),
        total: num(totalText),
        toLedger,
        toQuote,
        toStock
      })
      setDone(res)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setCommitting(false)
    }
  }

  function useSum(): void {
    setTotalText(money(sumAmount))
  }

  return (
    <div
      className="qt-page iv-page bill-page"
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={onDrop}
    >
      <div className="ent-head">
        <div>
          <h2>单据识别</h2>
          <p className="ent-sub">
            把进货单照片拖进来，机器认供货商、日期、合计和每行明细。所有格子都能改，改完再入账。
          </p>
        </div>
        <div className="ent-actions">
          {path ? (
            <button className="btn" onClick={reset} disabled={busy !== 'idle'}>
              换一张
            </button>
          ) : null}
          <button className="btn" onClick={() => setShowMobile(true)} title="用手机拍，拍完这边自动认">
            📱 手机拍
          </button>
          <button className="btn btn-primary" onClick={() => void pick()} disabled={busy !== 'idle'}>
            {busy === 'recognizing' ? '正在认…' : '选一张图'}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (!f) return
              const p = window.billApi.pathOfFile(f)
              if (p) void load(p)
              e.target.value = ''
            }}
          />
        </div>
      </div>

      {showMobile ? (
        <div className="mscan-mask" onClick={() => setShowMobile(false)}>
          <div className="mscan" onClick={(e) => e.stopPropagation()}>
            <div className="mscan-head">
              <h3>用手机拍这张单子</h3>
              <button className="mscan-x" onClick={() => setShowMobile(false)} title="关掉">
                ×
              </button>
            </div>
            {gw && !gw.running ? (
              <div className="mscan-bad">
                手机通道没起来{gw.error ? `：${gw.error}` : ''}。重启一下工作台再试。
              </div>
            ) : null}
            {qrData ? (
              <img className="mscan-qr" src={qrData} alt="扫码拍照" />
            ) : (
              <div className="mscan-wait">正在准备…</div>
            )}
            <ol className="mscan-steps">
              <li>手机连上店里这个 WiFi</li>
              <li>相机或微信扫上面的码</li>
              <li>点「拍照上传」，拍完这边自动认</li>
            </ol>
            {gw?.url ? (
              <div className="mscan-url">
                <span>{gw.url}</span>
                <button
                  className="mscan-copy"
                  onClick={() => {
                    void navigator.clipboard.writeText(gw.url)
                  }}
                >
                  复制
                </button>
              </div>
            ) : null}
            <p className="mscan-tip">
              扫不开的话：电脑得开着、手机连的 WiFi 要和电脑同一个。这个码不会变，存手机相册里下次直接扫。
            </p>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="bill-error">
          <b>没成</b>
          <span>{error}</span>
        </div>
      ) : null}

      {!path ? (
        <div
          className={`bill-drop${dragOver ? ' over' : ''}`}
          onClick={() => void pick()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') void pick()
          }}
        >
          <svg viewBox="0 0 24 24" width="44" height="44">
            <path
              d="M6 2h9l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M14 2v6h6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M8 13h8M8 17h5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
          <p className="bill-drop-t">把单据照片拖到这里</p>
          <p className="bill-drop-s">也可以点上面「选一张图」。打印单认得很准，手写单要当草稿核。</p>
        </div>
      ) : (
        <div className="bill-split">
          <div className="bill-left">
            <div className="bill-shot">
              {preview ? <img src={preview} alt="单据照片" /> : null}
              {busy === 'recognizing' ? (
                <div className="bill-mask">
                  <span className="bill-spin" />
                  <b>正在认这张单…</b>
                  <em>一般几秒，手写单可能要半分钟</em>
                </div>
              ) : null}
            </div>
            <div className="bill-shot-foot">
              <span title={path}>图：{path.split(/[\\/]/).pop()}</span>
              {costMs > 0 ? <span>认一次用了 {(costMs / 1000).toFixed(1)} 秒</span> : <span />}
            </div>
          </div>

          <div className="bill-right">
            {done ? (
              <div className="bill-done">
                <div className="bill-done-h">
                  <b>{done.errors.length > 0 ? '写了一半，下面看' : '写完了'}</b>
                  <button className="btn btn-xs btn-ghost" onClick={reset}>
                    再识别一张
                  </button>
                </div>
                <ul className="bill-done-list">
                  {done.ledger ? (
                    <li className="ok">
                      进货账：+¥{money(done.ledger.amount)}
                      {done.ledger.parts.length > 1
                        ? `　分 ${done.ledger.parts
                            .map((p) => `${p.kind} ¥${money(p.amount)}`)
                            .join(' / ')}`
                        : ''}
                      {done.ledger.merged
                        ? `　这天原来 ¥${money(done.ledger.beforeAmount)}，现在 ¥${money(done.ledger.afterAmount)}`
                        : `　${date}　${supplier}`}
                    </li>
                  ) : null}
                  {done.quote ? (
                    <li className={done.quote.added > 0 ? 'ok' : 'warn'}>
                      报价表：写进 {done.quote.added} 条
                      {done.quote.skipped.length > 0
                        ? `，跳过 ${done.quote.skipped.length} 条`
                        : ''}
                    </li>
                  ) : null}
                  {done.stock ? (
                    <li className={done.stock.lines > 0 ? 'ok' : 'warn'}>
                      库存：入库单 {done.stock.lines} 行，¥{money(done.stock.amount)}
                    </li>
                  ) : null}
                  {done.warnings.map((w) => (
                    <li className="warn" key={`w-${w}`}>
                      {w}
                    </li>
                  ))}
                  {done.errors.map((w) => (
                    <li className="bad" key={`e-${w}`}>
                      {w}
                    </li>
                  ))}
                  {done.quote?.skipped.map((w) => (
                    <li className="faint" key={`q-${w}`}>
                      报价跳过：{w}
                    </li>
                  ))}
                  {done.stock?.skipped.map((w) => (
                    <li className="faint" key={`s-${w}`}>
                      入库跳过：{w}
                    </li>
                  ))}
                </ul>
                <p className="bill-done-tip">
                  填错了不要在这页改，去进货账 / 报价表 / 库存报表里改那一条。
                </p>
              </div>
            ) : (
              <>
            {conf ? (
              <div className={`bill-conf ${CONF[conf]?.tone ?? 'warn'}`}>
                <b>{CONF[conf]?.text ?? '机器没给把握程度'}</b>
                {note ? <span>{note}</span> : null}
              </div>
            ) : null}

            <div className="bill-fields">
              <div className="bill-field">
                <span>供货商</span>
                <SupplierPicker value={supplier} onChange={setSupplier} />
              </div>
              <label className="bill-field">
                <span>日期</span>
                <input
                  className="qt-search"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
              </label>
              <label className="bill-field">
                <span>整单品类</span>
                <select
                  className="qt-search"
                  value={kind}
                  onChange={(e) => setKind(e.target.value)}
                >
                  {KINDS.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>
              <label className="bill-field">
                <span>单据合计</span>
                <input
                  className="qt-search"
                  inputMode="decimal"
                  placeholder="没写就空着"
                  value={totalText}
                  onChange={(e) => setTotalText(e.target.value)}
                />
              </label>
            </div>

            <div className="sl-sec">
              <div className="sl-sec-h">
                <b>明细 {rows.length} 行</b>
                <div className="bill-sec-tools">
                  <button className="btn btn-xs btn-ghost" onClick={addRow} disabled={busy !== 'idle'}>
                    ＋ 加一行
                  </button>
                </div>
              </div>

              <table className="ent-table bill-table">
                <thead>
                  <tr>
                    <th style={{ width: '24%' }}>品名</th>
                    <th style={{ width: '16%' }}>规格</th>
                    <th style={{ width: '12%' }}>品类</th>
                    <th style={{ width: '8%' }}>数量</th>
                    <th style={{ width: '7%' }}>单位</th>
                    <th style={{ width: '11%' }}>单价</th>
                    <th style={{ width: '17%' }}>金额</th>
                    <th style={{ width: '5%' }} />
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="bill-empty-cell">
                        还没有明细。识别失败就点「＋ 加一行」手抄。
                      </td>
                    </tr>
                  ) : (
                    rows.map((r) => {
                      const calc = rowAmount(r)
                      const bad =
                        r.amount.trim() !== '' &&
                        num(r.price) !== null &&
                        num(r.qty) !== null &&
                        Math.abs((num(r.price) ?? 0) * (num(r.qty) ?? 0) - (num(r.amount) ?? 0)) > 0.01
                      return (
                        <tr key={r.key}>
                          <td>
                            <input
                              className="bill-cell"
                              value={r.name}
                              placeholder="品名"
                              onChange={(e) => setCell(r.key, 'name', e.target.value)}
                            />
                            {(() => {
                              const s = suggests[r.key]
                              if (!r.name.trim() || !s || s.exact) return null
                              if (s.hits.length === 0) {
                                return <div className="bill-hint new">新品名，报价表里没这号</div>
                              }
                              return (
                                <div className="bill-hint">
                                  <span>像</span>
                                  {s.hits.slice(0, 2).map((h) => (
                                    <button
                                      key={h.name}
                                      type="button"
                                      className="bill-hint-pick"
                                      title={`${h.supplier} ${h.date}　${
                                        h.price === null ? '—' : h.price
                                      }/${h.unit || '—'}　点一下换成这个名`}
                                      onClick={() => setCell(r.key, 'name', h.name)}
                                    >
                                      {h.name}
                                    </button>
                                  ))}
                                </div>
                              )
                            })()}
                          </td>
                          <td>
                            <input
                              className="bill-cell spec-cell"
                              value={r.spec}
                              placeholder="—"
                              title={r.spec || '单据上的规格列，比如 20L、25kg*10袋、40-50'}
                              onChange={(e) => setCell(r.key, 'spec', e.target.value)}
                            />
                          </td>
                          <td>
                            <select
                              className={`bill-cell sel${r.kind ? ' own' : ''}`}
                              value={r.kind}
                              title={r.kind ? '这行单独按这个品类记账' : '跟上面整单的品类走'}
                              onChange={(e) => setCell(r.key, 'kind', e.target.value)}
                            >
                              <option value="">跟整单</option>
                              {KINDS.map((k) => (
                                <option key={k} value={k}>
                                  {k}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <input
                              className="bill-cell num"
                              inputMode="decimal"
                              value={r.qty}
                              placeholder="—"
                              onChange={(e) => setCell(r.key, 'qty', e.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              className="bill-cell"
                              value={r.unit}
                              placeholder="件"
                              onChange={(e) => setCell(r.key, 'unit', e.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              className="bill-cell num"
                              inputMode="decimal"
                              value={r.price}
                              placeholder="—"
                              onChange={(e) => setCell(r.key, 'price', e.target.value)}
                            />
                          </td>
                          <td>
                            <input
                              className={`bill-cell num${bad ? ' bad' : ''}`}
                              inputMode="decimal"
                              value={r.amount}
                              placeholder={calc === null ? '—' : money(calc)}
                              title={bad ? '单价×数量跟这格对不上，照原单填' : undefined}
                              onChange={(e) => setCell(r.key, 'amount', e.target.value)}
                            />
                          </td>
                          <td>
                            <button
                              className="bill-del"
                              title="删掉这行"
                              onClick={() => delRow(r.key)}
                            >
                              ×
                            </button>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="bill-sum">
              <div className="bill-sum-l">
                <span>
                  明细相加 <b>{money(sumAmount)}</b>
                </span>
                {total === null ? (
                  <button className="btn btn-xs btn-ghost" onClick={useSum} disabled={rows.length === 0}>
                    用这个数当合计
                  </button>
                ) : Math.abs(diff) < 0.01 ? (
                  <span className="bill-sum-ok">跟单据合计对上了</span>
                ) : (
                  <span className="bill-sum-bad">
                    跟单据合计差 <b>{money(Math.abs(diff))}</b>，钱对不上先别入账
                  </span>
                )}
              </div>
              <div className="bill-sum-r">
                {hasResult ? (
                  <button
                    className="btn"
                    onClick={() => void commit()}
                    disabled={
                      committing || busy !== 'idle' || (!toLedger && !toQuote && !toStock)
                    }
                  >
                    {committing ? '正在写…' : '确认写入'}
                  </button>
                ) : null}
              </div>
            </div>

            {hasResult ? (
              <div className="bill-go">
                <label className="bill-chk">
                  <input
                    type="checkbox"
                    checked={toLedger}
                    onChange={(e) => setToLedger(e.target.checked)}
                  />
                  <b>记进货账</b>
                  <em>
                    {toLedger ? `+¥${money(goAmount)}` : '不记'}
                    {toLedger && kindCount > 1 ? `　分 ${kindCount} 类` : ''}
                    {toLedger && dayTotal > 0 ? `　这天已有 ¥${money(dayTotal)}` : ''}
                  </em>
                </label>

                <label className="bill-chk">
                  <input
                    type="checkbox"
                    checked={toQuote}
                    onChange={(e) => setToQuote(e.target.checked)}
                  />
                  <b>灌报价表</b>
                  <em>{quoteCount > 0 ? `${quoteCount} 条` : '算不出单价'}</em>
                </label>

                <label className="bill-chk">
                  <input
                    type="checkbox"
                    checked={toStock}
                    onChange={(e) => setToStock(e.target.checked)}
                  />
                  <b>库存入库</b>
                  <em>{stockCount > 0 ? `${stockCount} 行` : '没数量'}</em>
                </label>
              </div>
            ) : null}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}