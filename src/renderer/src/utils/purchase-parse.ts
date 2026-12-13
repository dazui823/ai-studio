import type { PayKind } from '../../../main/services/ledger.service'

export interface ParsedItem {
  date: string
  supplier: string
  kind: PayKind
  /** 进货金额（成本口径） */
  amount: number
  /** 结算金额（付了多少） */
  settle: number
  /** 顺带记下货名，比如「老兵 白菜 230」里的白菜 */
  note: string
  /** 原文片段，方便出错时对照 */
  raw: string
}

export interface ParseResult {
  items: ParsedItem[]
  errors: string[]
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 结算类关键词：出现这些才算"付钱"，否则一律当进货 */
const SETTLE_WORDS = /结算|结账|支出|付款|付了|付|还款|还账|还/

/** 进货类关键词，从名字里剔掉 */
const BUY_WORDS = /进货|进了|买了|采购|进/

/** 品类推断：从原文里找线索，找不到就当食材 */
function guessKind(text: string): PayKind {
  if (/工资|薪|提成/.test(text)) return '工资'
  if (/酒|饮料|啤|白酒|红酒|可乐|雪碧|果汁|矿泉水/.test(text)) return '酒水'
  if (/餐具|碗|盘子|筷|杯子|勺子|打包盒|餐盒|纸巾|洗洁精/.test(text)) return '餐具'
  if (/电费|水费|气费|燃气|房租|租金|日杂|百货|清洁|办公|维修|电话|网费|物业|耗材/.test(text)) {
    return '消耗'
  }
  return '食材'
}

/** 从一段文字里抠出供货商和货名：第一个词是供货商，剩下的当备注 */
function cleanName(seg: string): { name: string; note: string } {
  const cleaned = seg
    .replace(SETTLE_WORDS, ' ')
    .replace(BUY_WORDS, ' ')
    .replace(/\d+(?:\.\d+)?/g, ' ')
    .replace(/元|块钱|块|人民币|斤|公斤|千克|个|箱|袋|包|瓶|条|件/g, ' ')
    .replace(/[:,.。;·\-—]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const words = cleaned.split(' ').filter(Boolean)
  return { name: words[0] ?? '', note: words.slice(1).join(' ') }
}

/**
 * 把一句人话拆成进货记录。
 * 支持：
 *   12.10 李强1000元
 *   12.10结算：电费300，日杂百货50
 *   12月11日 彦刚 进货 1200 结算 800
 * 没写日期就用今天；一个分段里出现"结算/付/还"就算付款，否则算进货。
 */
export function parsePurchaseText(raw: string, month: string): ParseResult {
  const errors: string[] = []
  const items: ParsedItem[] = []

  const text = raw
    .replace(/[：:]/g, ':')
    .replace(/[，、]/g, ',')
    .replace(/[；;。]/g, ',')
    .replace(/\s+/g, ' ')
    .trim()

  if (!text) return { items, errors: ['什么都没写'] }

  const [yStr, mStr] = month.split('-')
  const fallbackYear = Number(yStr) || new Date().getFullYear()
  const fallbackMonth = Number(mStr) || new Date().getMonth() + 1
  const today = new Date().getDate()

  // 先抓日期，抓到了就从正文里抹掉，免得被当成金额
  let date = `${fallbackYear}-${pad2(fallbackMonth)}-${pad2(today)}`
  let body = text
  const dm = text.match(/(\d{1,2})\s*[.\/月\-]\s*(\d{1,2})\s*[日号]?/)
  if (dm) {
    const mo = Number(dm[1])
    const da = Number(dm[2])
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      date = `${fallbackYear}-${pad2(mo)}-${pad2(da)}`
      body = text.replace(dm[0], ' ').trim()
    } else {
      errors.push(`「${dm[0]}」不像日期，今天先按 ${date.slice(5)} 记`)
    }
  }

  const segs = body
    .split(/[,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)

  if (segs.length === 0) return { items, errors: [...errors, '没看出是哪一笔'] }

  let mode: 'buy' | 'settle' = 'buy'

  for (const seg of segs) {
    const nums = seg.match(/\d+(?:\.\d+)?/g)
    if (!nums || nums.length === 0) {
      errors.push(`「${seg}」里没找到金额`)
      continue
    }

    // 一句话里说了一次"结算"，后面没明说进货的都跟着算结算
    const hasSettle = SETTLE_WORDS.test(seg)
    const hasBuy = BUY_WORDS.test(seg)
    if (hasSettle) mode = 'settle'
    if (hasBuy && !hasSettle) mode = 'buy'

    // 没逗号但塞了两笔：「结算 水费120 电费300」
    // 先把「3箱 / 2袋」这种数量擦掉，免得被当成一笔
    const forPairs = seg.replace(
      /\d+(?:\.\d+)?\s*(箱|袋|包|瓶|斤|公斤|千克|个|件|条|盒|桶|把|只|筐|捆)/g,
      ' '
    )
    const pairs = Array.from(forPairs.matchAll(/([^\d:]+?)\s*(\d+(?:\.\d+)?)/g)).map((m) => ({
      name: m[1],
      value: Number(m[2])
    }))
    if (pairs.length >= 2 && !(hasBuy && hasSettle)) {
      for (const p of pairs) {
        const c = cleanName(p.name)
        if (!c.name) {
          errors.push(`「${p.name.trim()}」没看出供货商是谁`)
          continue
        }
        items.push({
          date,
          supplier: c.name,
          kind: guessKind(seg),
          amount: mode === 'settle' ? 0 : p.value,
          settle: mode === 'settle' ? p.value : 0,
          note: c.note,
          raw: `${p.name.trim()} ${p.value}`
        })
      }
      continue
    }

    let amount = 0
    let settle = 0

    if (nums.length >= 2 && hasBuy && hasSettle) {
      // 「彦刚 进货 1200 结算 800」：两个数都有，按关键词切
      const cut = seg.search(SETTLE_WORDS)
      const a = seg.slice(0, cut).match(/\d+(?:\.\d+)?/)
      const b = seg.slice(cut).match(/\d+(?:\.\d+)?/)
      amount = a ? Number(a[0]) : 0
      settle = b ? Number(b[0]) : 0
    } else {
      // 一个数就是金额；多个数（如「3箱 260」）取最后一个，金额通常在后
      const value = Number(nums[nums.length - 1])
      if (mode === 'settle') settle = value
      else amount = value
    }

    const c = cleanName(seg)
    if (!c.name) errors.push(`「${seg}」没看出供货商是谁`)

    items.push({
      date,
      supplier: c.name || '未填供货商',
      kind: guessKind(seg),
      amount,
      settle,
      note: c.note,
      raw: seg
    })
  }

  return { items, errors }
}