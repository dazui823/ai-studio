import { evaluate } from './calc'

/** 支出格里的一句话：可能带项目名，也可能纯金额 */
export interface FlowItem {
  raw: string
  /** 项目 / 供货商名，空表示没写 */
  name: string
  /** 金额；算不出来是 null */
  amount: number | null
}

const HEAD_NOISE = /^(支出|付款|付了|付|还给|还账|还款|还|给|打款|转账|结算)\s*[:：]?\s*/
const TAIL_NOISE = /(货款|的费用|费用|款项|的钱)$/

/** 只留项目名：去掉「支出/付了」这类动词和「货款」这类尾巴 */
export function cleanFlowName(s: string): string {
  return s
    .replace(HEAD_NOISE, '')
    .replace(/[:：,，、;；]/g, ' ')
    .replace(/\s+/g, '')
    .replace(TAIL_NOISE, '')
    .trim()
}

/**
 * 解析支出格。支持这几种写法：
 *   100          纯金额，没有项目
 *   100元        同上
 *   李强100      项目 + 金额
 *   李强 100 元  同上
 *   支出李强100  同上（动词会被去掉）
 *   李强100货款  同上（尾巴会被去掉）
 */
export function parseFlow(raw: string): FlowItem {
  const t = (raw ?? '').trim()
  if (!t) return { raw: t, name: '', amount: 0 }

  const hasCn = /[\u4e00-\u9fa5]/.test(t)

  // 纯数字 / 算式
  if (!hasCn) {
    const v = evaluate(t.replace(/元|块钱|块/g, ''))
    return { raw: t, name: '', amount: v }
  }

  // 数字在末尾（最常见）
  const tail = t.match(/(\d+(?:\.\d+)?)\s*(?:元|块钱|块)?\s*$/)
  if (tail && tail.index !== undefined) {
    const name = cleanFlowName(t.slice(0, tail.index))
    return { raw: t, name, amount: Number(tail[1]) }
  }

  // 数字在中间：「李强100货款」
  const mid = t.match(/(\d+(?:\.\d+)?)/)
  if (mid && mid.index !== undefined) {
    const name = cleanFlowName(t.slice(0, mid.index))
    const tailText = t.slice(mid.index + mid[0].length)
    const amount = Number(mid[1])
    // 数字后面还有别的数字，说明不是单纯一笔
    return { raw: t, name: cleanFlowName(name + tailText), amount }
  }

  // 只有文字，没有数
  return { raw: t, name: cleanFlowName(t), amount: null }
}

/** 支出格只取金额，给余额推算用 */
export function flowAmount(raw: string): number | null {
  return parseFlow(raw).amount
}