/** 金额四舍五入到分 */
export function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/**
 * 算格子里的算式：支持 + - * / 和括号，比如「198+100-5」。
 * 自己写解析，不走 eval。算不出来返回 null，调用方原样留着不报错。
 */
export function evaluate(input: string): number | null {
  const s = input.replace(/\s+/g, '').replace(/[,，]/g, '')
  if (!s) return null
  if (!/^[0-9+\-*/().]+$/.test(s)) return null

  let i = 0
  const peek = () => s[i]

  const parseExpr = (): number => {
    let v = parseTerm()
    while (peek() === '+' || peek() === '-') {
      const op = s[i]
      i++
      const r = parseTerm()
      v = op === '+' ? v + r : v - r
    }
    return v
  }

  const parseTerm = (): number => {
    let v = parseFactor()
    while (peek() === '*' || peek() === '/') {
      const op = s[i]
      i++
      const r = parseFactor()
      v = op === '*' ? v * r : v / r
    }
    return v
  }

  const parseFactor = (): number => {
    if (peek() === '+') {
      i++
      return parseFactor()
    }
    if (peek() === '-') {
      i++
      return -parseFactor()
    }
    if (peek() === '(') {
      i++
      const v = parseExpr()
      if (peek() !== ')') throw new Error('括号没闭合')
      i++
      return v
    }
    const start = i
    while (i < s.length && /[0-9.]/.test(s[i])) i++
    if (start === i) throw new Error('不是数字')
    const n = Number(s.slice(start, i))
    if (!Number.isFinite(n)) throw new Error('不是数字')
    return n
  }

  try {
    const v = parseExpr()
    if (i !== s.length) return null
    return Number.isFinite(v) ? round2(v) : null
  } catch {
    return null
  }
}

/** 格子内容转数：空 → undefined，算式 → 结果 */
export function cellNum(v: string): number | undefined {
  const t = (v ?? '').trim()
  if (t === '') return undefined
  const n = evaluate(t)
  return n === null ? undefined : n
}