import { ipcMain, nativeImage, dialog, BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { extname } from 'node:path'
import { readConfig } from './config.service'
import type { PayKind } from './ledger.service'

/**
 * 进货单据识别（3.1-M21）
 *
 * 一件事：照片进，结构化草稿出。绝不自动入账，写不写、怎么写由人点确认。
 *
 * 链路：图片 → 缩放压缩 → 视觉模型（config.visionModel）→ 抠 JSON → 归一化字段。
 * 用的就是配置里那个 Qwen3-VL-8B，2026-12-16 拿两张真实单据测过：
 *   打印单几乎全对，手写单品名会认错几处、日期可能编年，所以 confidence 和 note 必须传下去，
 *   界面上要让人一眼看到「这是草稿」。
 */

export interface BillItemDraft {
  name: string
  /**
   * 规格：单据上有这一列就照抄（20L / 25kg*10袋 / 40-50 / 2.5kg袋），
   * 没有就是空串。别拿品名或单位来凑。
   */
  spec: string
  qty: number | null
  unit: string
  price: number | null
  amount: number | null
}

export interface BillDraft {
  /** 供货商店名，认不出就是空串 */
  supplier: string
  /** YYYY-MM-DD，认不出就是空串 */
  date: string
  /** 单据合计；手写单常空着，这里就是 null，不替它算 */
  totalAmount: number | null
  kind: PayKind
  items: BillItemDraft[]
  /** 模型自评 */
  confidence: 'high' | 'medium' | 'low'
  /** 模型觉得哪里不确定 */
  note: string
  /** 模型原始输出，出问题时好排查 */
  raw: string
  /** 这次识别花了多少毫秒 */
  costMs: number
}

/** 单张图上限 12MB，超了直接拒，别硬传 */
const MAX_BYTES = 12 * 1024 * 1024
/** 长边压到 1600，够认字又省 token（原图 357KB→压完约 200KB） */
const MAX_EDGE = 1600
const TIMEOUT_MS = 90_000

const KINDS: PayKind[] = ['食材', '酒水', '餐具', '消耗', '工资']

const PROMPT_TEMPLATE = [
  '你是中餐酒店的进货单据识别助手。看这张单据照片，把信息整理成 JSON。',
  '只输出 JSON 本体，不要解释，不要 markdown 代码块。',
  '',
  '今天的日期是 {TODAY}，推算单据日期时以此为基准，年份优先填今年。',
  '',
  '输出格式：',
  '{',
  '  "supplier": "供货商店名，取单据最上方最大的那个标题",',
  '  "date": "YYYY-MM-DD；只写了月日就按今年补；完全没写或看不清就 null",',
  '  "totalAmount": 单据上的合计金额，纯数字，没有就 null,',
  '  "kind": "食材|酒水|餐具|消耗 四选一",',
  '  "items": [{"name":"品名","spec":"规格","qty":数量,"unit":"单位","price":单价,"amount":金额}],',
  '  "confidence": "high|medium|low",',
  '  "note": "一句话说明哪里不确定，比如合计没填、字迹不清"',
  '}',
  '',
  '容易搞错的地方，务必注意：',
  '1. 表格最左边的 1、2、3 是行号，不是数量。数量要去「数量」那一列找。',
  '2. 单价 × 数量 = 金额。三个数对不上时，以单据上写明的金额为准。',
  '3. 手写单据认不准的字不要猜成别的词，按最可能的写法写，并在 note 里说明哪个字没看清。',
  '4. 手写单的合计栏常常空着，这时 totalAmount 填 null，不要自己加总。',
  '5. 手写的月日看不清时，date 直接填 null 并在 note 里说明，不要猜一个日期——猜错的日期比空着更容易害人。',
  '6. 送货地址、联系电话、退换货声明，不要放进 items。',
  '7. 「规格」那一列原样抄：20L、25kg*10袋、40-50、2.5kg/袋 这类就是我说的规格。',
  '   没有这一列、或者这行是空的，spec 填 ""。不要把品名、单位、数量挪过去充数。',
  '8. 品名和规格是两回事。「大虾 40-50」里，name 是「大虾」，spec 是「40-50」，别合成一个。',
  '',
  '数值一律不带单位。'
].join('\n')

function todayStr(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? round2(n) : null
}

function strOrEmpty(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function pickKind(raw: unknown): PayKind {
  const s = strOrEmpty(raw)
  if (!s) return '食材'
  const hit = KINDS.find((k) => s === k)
  if (hit) return hit
  // 模型爱写「食品」「食材类」，按包含关系再收一次
  const loose = KINDS.find((k) => s.includes(k))
  return loose ?? '食材'
}

/** 模型输出可能被 ``` 包着，也可能前后带两句客气话，抠出第一个 { 到最后一个 } */
function extractJson(text: string): Record<string, unknown> {
  const s = String(text || '').trim()
  if (!s) throw new Error('模型返回是空的')
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced ? fenced[1] : s
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型没按格式返回 JSON：' + s.slice(0, 120))
  const parsed = JSON.parse(body.slice(start, end + 1)) as unknown
  if (!parsed || typeof parsed !== 'object') throw new Error('模型返回的不是对象')
  return parsed as Record<string, unknown>
}

/** 读图并压成 data URL：优先用 Electron 缩放，缩不了就用原图 */
async function toDataUrl(imagePath: string): Promise<string> {
  if (!existsSync(imagePath)) throw new Error('图片找不到：' + imagePath)
  const stat = await fs.stat(imagePath)
  if (stat.size > MAX_BYTES) {
    throw new Error(`图片 ${(stat.size / 1024 / 1024).toFixed(1)}MB，超过 12MB 上限`)
  }

  try {
    const img = nativeImage.createFromPath(imagePath)
    if (!img.isEmpty()) {
      const size = img.getSize()
      const longest = Math.max(size.width, size.height)
      const scaled =
        longest > MAX_EDGE
          ? img.resize({
              width: Math.max(1, Math.round((size.width * MAX_EDGE) / longest)),
              height: Math.max(1, Math.round((size.height * MAX_EDGE) / longest)),
              quality: 'good'
            })
          : img
      const jpg = scaled.toJPEG(85)
      if (jpg.length > 0) return 'data:image/jpeg;base64,' + jpg.toString('base64')
    }
  } catch {
    // 缩放失败不阻断，走原图
  }

  const buf = await fs.readFile(imagePath)
  const ext = extname(imagePath).toLowerCase()
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
  return `data:${mime};base64,${buf.toString('base64')}`
}

/** 识别一张单据。失败抛中文原因，界面直接显示 */
export async function recognizeBill(imagePath: string): Promise<BillDraft> {
  const cfg = await readConfig()
  if (!cfg.apiKey.trim()) {
    throw new Error('还没配密钥。到「模型设置」填上硅基流动的 key 再来识别。')
  }
  const base = (cfg.baseUrl || '').trim().replace(/\/+$/, '')
  if (!base) throw new Error('配置里没有接口地址，到「模型设置」补上')
  const model = (cfg.visionModel || '').trim() || 'Qwen/Qwen3-VL-8B-Instruct'

  const dataUrl = await toDataUrl(imagePath)
  const t0 = Date.now()

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let text = ''
  try {
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: PROMPT_TEMPLATE.replace('{TODAY}', todayStr()) },
              { type: 'image_url', image_url: { url: dataUrl } }
            ]
          }
        ],
        temperature: 0.1,
        max_tokens: 1500
      }),
      signal: controller.signal
    })

    if (res.status === 401) {
      throw new Error('AUTH:密钥无效（HTTP 401），到「模型设置」重填密钥')
    }
    if (res.status === 402) {
      throw new Error('UPSTREAM:账户余额不足（HTTP 402），先充值再识别')
    }
    if (!res.ok) {
      let msg = `HTTP ${res.status}`
      try {
        const body = (await res.json()) as { message?: string; error?: { message?: string } }
        msg = body.message ?? body.error?.message ?? msg
      } catch {
        // 解析失败就用状态码
      }
      throw new Error(`UPSTREAM:识别服务返回 ${msg}`)
    }

    const body = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>
    }
    text = String(body.choices?.[0]?.message?.content ?? '')
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      throw new Error('识别超时了（90 秒没响应）。换张清楚点的照片，或者检查一下网络。')
    }
    throw e
  } finally {
    clearTimeout(timer)
  }

  const obj = extractJson(text)

  const items: BillItemDraft[] = []
  const rawItems = Array.isArray(obj.items) ? obj.items : []
  for (const it of rawItems) {
    if (!it || typeof it !== 'object') continue
    const o = it as Record<string, unknown>
    const name = strOrEmpty(o.name)
    if (!name) continue
    items.push({
      name,
      spec: strOrEmpty(o.spec),
      qty: numOrNull(o.qty),
      unit: strOrEmpty(o.unit),
      price: numOrNull(o.price),
      amount: numOrNull(o.amount)
    })
  }

  const rawDate = strOrEmpty(obj.date)
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : ''
  const confRaw = strOrEmpty(obj.confidence).toLowerCase()
  const confidence: BillDraft['confidence'] =
    confRaw === 'high' ? 'high' : confRaw === 'low' ? 'low' : 'medium'

  return {
    supplier: strOrEmpty(obj.supplier),
    date,
    totalAmount: numOrNull(obj.totalAmount),
    kind: pickKind(obj.kind),
    items,
    confidence,
    note: strOrEmpty(obj.note),
    raw: text,
    costMs: Date.now() - t0
  }
}

/** 弹窗选一张单据照片。取消返回 null */
async function pickImage(): Promise<string | null> {
  const opts = {
    title: '选一张单据照片',
    properties: ['openFile' as const],
    filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }]
  }
  const win = BrowserWindow.getFocusedWindow()
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  if (res.canceled || res.filePaths.length === 0) return null
  return res.filePaths[0]
}

export function registerBillIpc(): void {
  ipcMain.handle('bill:pick', async () => pickImage())
  ipcMain.handle('bill:preview', async (_e, imagePath: string) => toDataUrl(imagePath))
  ipcMain.handle('bill:recognize', async (_e, imagePath: string) => recognizeBill(imagePath))
}