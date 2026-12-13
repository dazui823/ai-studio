#!/usr/bin/env node
/**
 * 清理孤儿数据：把 projectId 指向已不存在项目的方案 / 封面图 / 对话记录删掉。
 * 用法：node scripts/clean-orphans.mjs "<db 目录>"
 * 只读 projects.json 建立项目 id 集合，再过滤其余索引文件；不动 media 里的文件。
 */
import { promises as fs } from 'node:fs'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const dbDir = resolve(process.argv[2] || 'db')

if (!existsSync(dbDir)) {
  console.error(`目录不存在：${dbDir}`)
  process.exit(1)
}

async function readJson(name, fallback) {
  const file = join(dbDir, name)
  if (!existsSync(file)) return fallback
  try {
    return JSON.parse(await fs.readFile(file, 'utf-8'))
  } catch (e) {
    console.error(`读不了 ${name}：${e.message}`)
    return fallback
  }
}

const projects = await readJson('projects.json', [])
const alive = new Set(projects.map((p) => p.id))
console.log(`项目 ${projects.length} 个：${[...alive].join(', ') || '(无)'}`)

let total = 0
for (const name of ['plans.json', 'images.json', 'chat.json']) {
  const file = join(dbDir, name)
  if (!existsSync(file)) continue
  const all = await readJson(name, [])
  const kept = all.filter((r) => !r.projectId || alive.has(r.projectId))
  const removed = all.length - kept.length
  total += removed
  if (removed > 0) {
    await fs.writeFile(file, JSON.stringify(kept, null, 2), 'utf-8')
  }
  console.log(`${name}：${all.length} 条 → 保留 ${kept.length}，删孤儿 ${removed}`)
}

console.log(total === 0 ? '没有孤儿数据。' : `共清理 ${total} 条孤儿记录。`)