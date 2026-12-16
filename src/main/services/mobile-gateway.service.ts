import { app, ipcMain } from 'electron'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { networkInterfaces } from 'node:os'
import { mkdir, writeFile, readdir, stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

/** 默认端口，被占用就往后顺延 */
const BASE_PORT = 47823
/** 单次请求体上限：手机原图压过之后一般 300KB 内，留足余量 */
const MAX_BODY = 20 * 1024 * 1024

let server: Server | null = null
let port = 0
let token = ''
let lastError = ''
/** 图落盘之后的回调，由主进程接进来做识别 */
let onShotHook: ((path: string, bytes: number) => void) | null = null
/**
 * 最近一张还没被界面取走的图。
 * 页面刚启动时事件没人接，靠这个在页面加载完后补发一次；超过 60 秒就当过期。
 */
let pendingShot: { path: string; at: number } | null = null

export interface GatewayOptions {
  onShot?: (path: string, bytes: number) => void
}

/** 挑一个能用的局域网 IPv4，优先 192.168 段（家里/店里最常见的网段） */
export function lanIp(): string {
  const nets = networkInterfaces()
  const all: string[] = []
  for (const list of Object.values(nets)) {
    for (const n of list ?? []) {
      if (n.family === 'IPv4' && !n.internal) all.push(n.address)
    }
  }
  return (
    all.find((a) => a.startsWith('192.168.')) ??
    all.find((a) => a.startsWith('10.')) ??
    all.find((a) => a.startsWith('172.')) ??
    all[0] ??
    '127.0.0.1'
  )
}

/** 手机传上来的图落在用户数据目录下，不进临时目录，免得被系统清 */
export function inboxDir(): string {
  return join(app.getPath('userData'), 'mobile-inbox')
}

/** 当前连接信息，界面拿它做二维码 */
export interface MobileGatewayInfo {
  running: boolean
  ip: string
  port: number
  url: string
  inbox: string
  error: string
}

export function gatewayInfo(): MobileGatewayInfo {
  const ip = lanIp()
  return {
    running: Boolean(server && server.listening),
    ip,
    port,
    url: server ? `http://${ip}:${port}/?t=${token}` : '',
    inbox: inboxDir(),
    error: lastError
  }
}

/** 手机端页面：一个拍照按钮 + 上传进度 + 最近几张。纯内联，不走外部静态资源 */
const mobilePage = (tk: string): string => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="format-detection" content="telephone=no">
<title>拍照入库</title>
<style>
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { max-width: 100%; overflow-x: hidden; }
  body { margin: 0; min-height: 100vh; background: #0f1115; color: #e8eaef;
         font: 16px/1.6 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
         padding: 28px 18px 40px; }
  .wrap { width: 100%; max-width: 440px; margin: 0 auto; }
  h1 { font-size: 20px; margin: 0 0 6px; font-weight: 600; text-align: center; }
  .sub { color: #8b93a7; font-size: 13px; margin-bottom: 28px; text-align: center; }
  .shot { display: block; width: 100%; padding: 26px 0; text-align: center;
          background: linear-gradient(135deg, #3370ff, #2b5ce6); color: #fff; border-radius: 16px;
          font-size: 20px; font-weight: 600; letter-spacing: 1px; }
  .shot:active { transform: scale(.98); }
  .shot.busy { background: #2a2f3a; color: #8b93a7; }
  .tip { margin-top: 18px; font-size: 13px; color: #8b93a7; text-align: center; }
  .list { margin-top: 30px; }
  .list h2 { font-size: 13px; color: #6b7280; font-weight: 500; margin: 0 0 10px; }
  .item { display: flex; justify-content: space-between; gap: 12px; padding: 12px 14px; background: #181b22;
          border-radius: 10px; margin-bottom: 8px; font-size: 14px; }
  .item span:last-child { color: #6b7280; font-size: 12px; flex: none; }
  .ok { color: #34d399; } .bad { color: #f87171; }
</style>
</head>
<body>
<div class="wrap">
  <h1>拍单据</h1>
  <div class="sub">拍完自动传到电脑，回电脑上核对确认</div>
  <label class="shot" id="btn" for="cam">📷 拍照上传</label>
  <input id="cam" type="file" accept="image/*" capture="environment" hidden>
  <div class="tip" id="tip">对平单据、别拍歪，字要能看清</div>
  <div class="list"><h2>刚传的</h2><div id="list"></div></div>
</div>
<script>
  var T = ${JSON.stringify(tk)};
  var cam = document.getElementById('cam');
  var btn = document.getElementById('btn');
  var tip = document.getElementById('tip');
  var list = document.getElementById('list');

  function shrink(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var max = 2200;
        var w = img.width, h = img.height;
        if (w > max || h > max) {
          var r = Math.min(max / w, max / h);
          w = Math.round(w * r); h = Math.round(h * r);
        }
        var c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        res(c.toDataURL('image/jpeg', 0.86).split(',')[1]);
      };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('图读不出来')); };
      img.src = url;
    });
  }

  function addRow(name, ok, msg) {
    var row = document.createElement('div');
    row.className = 'item';
    var a = document.createElement('span');
    a.className = ok ? 'ok' : 'bad';
    a.textContent = name;
    var b = document.createElement('span');
    b.textContent = msg;
    row.appendChild(a); row.appendChild(b);
    list.insertBefore(row, list.firstChild);
  }

  cam.addEventListener('change', async function () {
    var f = cam.files && cam.files[0];
    cam.value = '';
    if (!f) return;
    btn.className = 'shot busy';
    btn.textContent = '上传中…';
    tip.textContent = '正在压缩上传，别关页面';
    try {
      var data = await shrink(f);
      var r = await fetch('/upload?t=' + encodeURIComponent(T), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: data, name: f.name })
      });
      var j = await r.json();
      if (j.ok) {
        addRow('已传上去', true, j.bytes ? Math.round(j.bytes / 1024) + ' KB' : 'OK');
        tip.textContent = '传好了，回电脑上核对这一步别忘';
      } else {
        addRow('传失败', false, j.error || '未知');
        tip.textContent = j.error || '传失败了，再试一次';
      }
    } catch (e) {
      addRow('传失败', false, String(e.message || e));
      tip.textContent = '网络断了或电脑关了，检查一下 WiFi';
    }
    btn.className = 'shot';
    btn.textContent = '📷 再拍一张';
  });
</script>
</body>
</html>`

/** 读请求体，超上限直接断 */
const readBody = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) {
        reject(new Error('图太大了，换一张小点的'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

const sendJson = (res: ServerResponse, code: number, body: unknown): void => {
  const text = JSON.stringify(body)
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  res.end(text)
}

/** 一张图落盘：时间戳+随机后缀，返回绝对路径 */
const saveShot = async (base64: string): Promise<{ path: string; bytes: number }> => {
  const dir = inboxDir()
  await mkdir(dir, { recursive: true })
  const stamp = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const name =
    `bill-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-` +
    `${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}-` +
    `${randomBytes(2).toString('hex')}.jpg`
  const buf = Buffer.from(base64, 'base64')
  const full = join(dir, name)
  await writeFile(full, buf)
  return { path: full, bytes: buf.length }
}

const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)

  // 除首页外一律校验 token，免得同一个 WiFi 下别人也能往你库里塞单子
  if (url.pathname === '/' || url.pathname === '/index.html') {
    if (url.searchParams.get('t') !== token) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<meta charset="utf-8"><body style="font:16px sans-serif;padding:40px;color:#666">这个链接不对，回电脑上重新扫一次码</body>')
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(mobilePage(token))
    return
  }

  if (url.pathname === '/upload' && req.method === 'POST') {
    if (url.searchParams.get('t') !== token) {
      sendJson(res, 403, { ok: false, error: '链接失效了，重新扫码' })
      return
    }
    try {
      const raw = await readBody(req)
      const parsed = JSON.parse(raw.toString('utf8')) as { data?: string; name?: string }
      if (!parsed.data || parsed.data.length < 100) {
        sendJson(res, 400, { ok: false, error: '没收到图' })
        return
      }
      const saved = await saveShot(parsed.data)
      sendJson(res, 200, { ok: true, path: saved.path, bytes: saved.bytes })
      // 先存一份待取，界面要是还没起来，加载完能补上
      pendingShot = { path: saved.path, at: Date.now() }
      // 再把事件推给已经开着的界面；识别慢不能卡住手机页面
      try {
        onShotHook?.(saved.path, saved.bytes)
      } catch {
        /* 回调炸了不影响上传本身 */
      }
    } catch (e) {
      sendJson(res, 400, { ok: false, error: (e as Error).message })
    }
    return
  }

  sendJson(res, 404, { ok: false, error: '没有这个地址' })
}

/** 端口被占就试下一个，最多试 10 个 */
const listenOn = (s: Server, start: number, tries = 10): Promise<number> =>
  new Promise((resolve, reject) => {
    let current = start
    const attempt = (): void => {
      s.once('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'EADDRINUSE' && tries > 0) {
          tries -= 1
          current += 1
          attempt()
          return
        }
        reject(e)
      })
      s.listen(current, '0.0.0.0', () => resolve(current))
    }
    attempt()
  })

/** 令牌落盘，重启后扫码链接不变，省得你每次重新扫 */
const tokenFile = (): string => join(app.getPath('userData'), 'mobile-token.txt')

const ensureToken = async (): Promise<string> => {
  try {
    const t = (await readFile(tokenFile(), 'utf8')).trim()
    if (t.length >= 8) return t
  } catch {
    /* 没有就新建一个 */
  }
  const t = randomBytes(8).toString('hex')
  try {
    await writeFile(tokenFile(), t, 'utf8')
  } catch {
    /* 写不进去就只在本进程内有效 */
  }
  return t
}

export async function startGateway(options: GatewayOptions = {}): Promise<MobileGatewayInfo> {
  if (server && server.listening) {
    if (options.onShot) onShotHook = options.onShot
    return gatewayInfo()
  }
  if (options.onShot) onShotHook = options.onShot
  lastError = ''
  token = await ensureToken()
  const s = createServer((req, res) => {
    void handle(req, res).catch((e: Error) => {
      try {
        sendJson(res, 500, { ok: false, error: e.message })
      } catch {
        /* 头已经发出去了，忽略 */
      }
    })
  })
  try {
    port = await listenOn(s, BASE_PORT)
    server = s
    // 把连接信息写一份到数据目录，排查问题时不用猜
    try {
      await writeFile(
        join(app.getPath('userData'), 'mobile-gateway.json'),
        JSON.stringify({ ...gatewayInfo(), startedAt: new Date().toISOString() }, null, 2),
        'utf8'
      )
    } catch {
      /* 写不进去不影响主流程 */
    }
    return gatewayInfo()
  } catch (e) {
    lastError = (e as Error).message
    server = null
    port = 0
    return gatewayInfo()
  }
}

export function stopGateway(): void {
  if (server) {
    server.close()
    server = null
  }
}

/** 收到的单子按时间倒序列出来，界面用得上 */
export async function listShots(): Promise<Array<{ name: string; path: string; bytes: number; at: string }>> {
  const dir = inboxDir()
  try {
    const names = await readdir(dir)
    const rows: Array<{ name: string; path: string; bytes: number; at: string }> = []
    for (const n of names) {
      if (!n.toLowerCase().endsWith('.jpg')) continue
      const full = join(dir, n)
      const st = await stat(full)
      rows.push({ name: n, path: full, bytes: st.size, at: st.mtime.toISOString() })
    }
    return rows.sort((a, b) => (a.at < b.at ? 1 : -1))
  } catch {
    return []
  }
}

/** 界面加载完来取一次：取走即清，超过 60 秒的当过期丢掉 */
export function takePendingShot(): string | null {
  if (!pendingShot) return null
  const one = pendingShot
  pendingShot = null
  if (Date.now() - one.at > 60000) return null
  return one.path
}

export function registerMobileIpc(): void {
  ipcMain.handle('mobile:start', async () => startGateway())
  ipcMain.handle('mobile:stop', async () => {
    stopGateway()
    return gatewayInfo()
  })
  ipcMain.handle('mobile:info', async () => gatewayInfo())
  ipcMain.handle('mobile:shots', async () => listShots())
  ipcMain.handle('mobile:openFolder', async () => inboxDir())
  ipcMain.handle('mobile:take-pending', async () => takePendingShot())
}