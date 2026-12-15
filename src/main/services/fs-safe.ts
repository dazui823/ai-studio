import { promises as fs } from 'node:fs'

/**
 * 先写临时文件再改名。
 *
 * 直接 fs.writeFile 覆盖原文件时，进程正好在写的中途被杀（断电、任务管理器结束进程、
 * 崩溃），json 就会变成空文件或半截，315 条报价、437 道菜全没。
 * 改名是文件系统级原子操作：要么旧文件原封不动，要么新文件完整到位，不存在中间态。
 */
async function renameWithRetry(from: string, to: string, times = 3): Promise<void> {
  for (let i = 0; i < times; i++) {
    try {
      await fs.rename(from, to)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      // Windows 上目标文件被杀软或别的程序短暂占用会 EPERM/EBUSY，退避再试
      if ((code === 'EPERM' || code === 'EBUSY') && i < times - 1) {
        await new Promise((r) => setTimeout(r, 80 * (i + 1)))
        continue
      }
      throw e
    }
  }
}

export async function writeFileAtomic(file: string, data: string): Promise<void> {
  // 临时文件用固定后缀：上次崩溃留下的残骸这次直接覆盖，不会在 db 里堆一地 .tmp
  const tmp = `${file}.tmp`
  try {
    await fs.writeFile(tmp, data, 'utf-8')
    await renameWithRetry(tmp, file)
  } catch (e) {
    // 写失败就收拾干净；原文件从头到尾没被碰过
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw e
  }
}

export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await writeFileAtomic(file, JSON.stringify(data, null, 2))
}