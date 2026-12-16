import { ipcMain } from 'electron'
import { readQuote } from './quote.service'

/**
 * 品名对齐（3.1-M26）
 *
 * 识别出来的品名经常差一点：单子上写「大虾」，报价表里叫「40/50大虾」；
 * 或者手写单认成「批腿」。这一步只做一件事——告诉人「这个名儿像哪个」。
 *
 * 三条军规：
 * 1. 只提示，绝不自动改。匹配错了顶多多看一眼，改错了就是脏数据。
 * 2. 完全同名什么都不返回，别拿废话占地方。
 * 3. 宁可不提也别乱提：两字词差一个字多半是两个东西，不提示。
 */

export interface NameHit {
  name: string
  unit: string
  price: number | null
  supplier: string
  date: string
  score: number
}

export interface NameSuggest {
  input: string
  /** 跟现有品名一字不差 */
  exact: boolean
  /** 相似候选，最多 3 个 */
  hits: NameHit[]
}

/** 相似到这个程度才值得提示。低于它的不显示，避免满屏灰字没人看 */
const LIKE_MIN = 0.6

/** 归一化：去空白、去括号斜杠这类分隔符、全角数字转半角、小写 */
function norm(raw: string): string {
  return (raw || '')
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, '')
    .replace(/[()[\]{}【】「」《》]/g, '')
    .replace(/[/\\、,，.。·\-_]/g, '')
    .toLowerCase()
}

function lev(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev: number[] = []
  for (let j = 0; j <= b.length; j++) prev.push(j)
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i]
    for (let j = 1; j <= b.length; j++) {
      cur.push(
        Math.min(
          prev[j] + 1,
          cur[j - 1] + 1,
          prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        )
      )
    }
    prev = cur
  }
  return prev[b.length]
}

/**
 * 相似度 0~1。
 * 包含关系单独加分：「大虾」在「4050大虾」里，编辑距离算出来很低，
 * 但人一看就是同一个东西，所以短的被长的包住时直接给到 0.75 以上。
 */
function score(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  const short = a.length <= b.length ? a : b
  const long = a.length <= b.length ? b : a
  if (short.length >= 2 && long.includes(short)) {
    return 0.75 + 0.25 * (short.length / long.length)
  }
  return Math.max(0, 1 - lev(a, b) / Math.max(a.length, b.length))
}

export async function suggestNames(names: string[]): Promise<NameSuggest[]> {
  const data = await readQuote()

  // 按品名聚合，留最新那一条（同品名不同供货商/日期会重复很多次）
  const latest = new Map<
    string,
    { name: string; unit: string; price: number | null; supplier: string; date: string; n: string }
  >()
  for (const q of data.items) {
    const name = (q.name || '').trim()
    if (!name) continue
    const cur = latest.get(name)
    if (!cur || (q.date || '') > (cur.date || '')) {
      latest.set(name, {
        name,
        unit: q.unit || '',
        price: typeof q.price === 'number' ? q.price : null,
        supplier: q.supplier || '',
        date: q.date || '',
        n: norm(name)
      })
    }
  }
  const pool = [...latest.values()]

  return (Array.isArray(names) ? names : []).map((raw) => {
    const a = norm(raw)
    if (!a) return { input: raw, exact: false, hits: [] }

    const exact = pool.some((p) => p.n === a)
    if (exact) return { input: raw, exact: true, hits: [] }

    const hits = pool
      .map((p) => ({ p, s: score(a, p.n) }))
      .filter((x) => x.s >= LIKE_MIN)
      .sort((x, y) => y.s - x.s)
      .slice(0, 3)
      .map((x) => ({
        name: x.p.name,
        unit: x.p.unit,
        price: x.p.price,
        supplier: x.p.supplier,
        date: x.p.date,
        score: Math.round(x.s * 100) / 100
      }))

    return { input: raw, exact: false, hits }
  })
}

export function registerBillNameIpc(): void {
  ipcMain.handle('bill:suggest', async (_e, names: string[]) => suggestNames(names))
}