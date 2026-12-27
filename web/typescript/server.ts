// A page where a person uses the app. What it looks like and does is page.html, beside this file: make that the screen your app needs.
// Or bring your own UI (React, Svelte, anything): build it to ui/dist/ in the app, or set UI_DEV_URL to its dev server. See README.md.
import * as liquid from 'liquid'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'

const { call, folder } = liquid
/** Parts of the kit that older versions of it may not have. A namespace import gives undefined for them instead of failing to load. */
const kit = liquid as Record<string, any>

/** Only this computer. Whoever has the link can do what the app can, so think before you open it to others. */
const HOST = '127.0.0.1'

let server: ReturnType<typeof Bun.serve>
let key = ''
/** The open pages, which hear of changes and of what plugins say (the first shape, on /events). */
const pages = new Set<ReadableStreamDefaultController<string>>()
/** The same for /api/events, which hears every hook this plugin joins, as { hook, value }. */
const listeners = new Set<ReadableStreamDefaultController<string>>()

export function start() {
  key = kept('key', () => randomBytes(24).toString('hex'))
  // The system picks a free port the first time, and it stays the same, so that a bookmark goes on working.
  const port = Number(kept('port', () => '0'))
  try { server = open(port) } catch { server = open(0) }
  writeFileSync(join(folder(), 'port'), String(server.port))
}
const open = (port: number) => Bun.serve<Upstream, {}>({ port, hostname: HOST, idleTimeout: 0, fetch: serve, websocket: relay })
function kept(name: string, make: () => string): string {
  const file = join(folder(), name)
  if (!existsSync(file)) writeFileSync(file, make(), { mode: 0o600 })
  return readFileSync(file, 'utf8').trim()
}

/** The link of the app's page, for a person to open in a browser on this computer. */
export const address = () => `http://${HOST}:${server.port}/?key=${key}`

export function on({ hook, value }: { hook: string, value: any }) {
  send(listeners, { hook, value })
  if (hook === 'liquid.told') send(pages, { told: `${value?.plugin}: ${value?.text}` })
  else if (hook === 'liquid.changed') send(pages, { changed: value?.why })
}
function send(to: Set<ReadableStreamDefaultController<string>>, m: object) {
  const line = `data: ${JSON.stringify(m)}\n\n`
  for (const p of to) try { p.enqueue(line) } catch { to.delete(p) }
}

function same(a: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(key)]
  return x.length === y.length && timingSafeEqual(x, y)
}
const tools = async (): Promise<any[]> => (await call('liquid.tools')).filter((t: any) => t.tool !== 'web.address')
const HEADERS = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' }
const NOT_FOR_PAGE = (tool: string) => Response.json({ error: `there is no tool ${tool} for this page` }, { headers: HEADERS })

async function serve(r: Request, s: typeof server): Promise<Response | undefined> {
  const url = new URL(r.url)
  // Cookies are for all ports of a computer, so the name says which.
  const cookie = `liquid_${server.port}`
  if (same(url.searchParams.get('key') ?? '')) return new Response(null, { status: 303, headers: { ...HEADERS, location: '/', 'set-cookie': `${cookie}=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000` } })
  const has = (r.headers.get('cookie') ?? '').split('; ').find((c) => c.startsWith(cookie + '='))?.slice(cookie.length + 1) ?? ''
  if (!same(has)) return new Response('Open this page with the link that the tool web.address gives.\n', { status: 401, headers: HEADERS })
  const from = r.headers.get('origin')
  if (from && from !== `http://${HOST}:${server.port}`) return new Response('not from there\n', { status: 403 })
  switch (`${r.method} ${url.pathname}`) {
    case 'GET /tools': case 'GET /api/tools': return Response.json(await tools(), { headers: HEADERS })
    case 'GET /events': return events(r, pages)
    case 'GET /api/events': return events(r, listeners)
    case 'POST /call': case 'POST /api/call': {
      const { tool, input } = await asked(r)
      if (!(await tools()).some((t) => t.tool === tool)) return NOT_FOR_PAGE(tool)
      try { return Response.json({ value: shown(await call(tool, input ?? {}, { from: 'a person', signal: r.signal })) ?? null }, { headers: HEADERS }) } catch (e) { return Response.json({ error: (e as Error).message }, { headers: HEADERS }) }
    }
    case 'POST /api/stream': {
      const { tool, input } = await asked(r)
      if (!(await tools()).some((t) => t.tool === tool)) return NOT_FOR_PAGE(tool)
      return stream(r, tool, input ?? {})
    }
    case 'GET /api/inspect': {
      try {
        const seen = kit.inspect ? await kit.inspect() : kit.request ? await kit.request('host/inspect', {}) : null
        if (seen == null) return Response.json({ error: 'this version of Liquid cannot be inspected from a plugin' }, { status: 501, headers: HEADERS })
        return Response.json(seen, { headers: HEADERS })
      } catch (e) { return Response.json({ error: (e as Error).message }, { status: 502, headers: HEADERS }) }
    }
    case 'GET /api/panels': {
      try {
        const items = kit.listContributions ? await kit.listContributions({ kind: 'ui.panel' })
          : kit.request ? (await kit.request('contributions/list', { kind: 'ui.panel' }))?.items : []
        return Response.json(Array.isArray(items) ? items : [], { headers: HEADERS })
      } catch { return Response.json([], { headers: HEADERS }) }
    }
    case 'GET /sdk.js': return new Response(SDK, { headers: { ...HEADERS, 'content-type': 'text/javascript; charset=utf-8' } })
  }
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return new Response('there is nothing here\n', { status: 404, headers: HEADERS })
  if (r.method !== 'GET' && r.method !== 'HEAD') return new Response('there is nothing here\n', { status: 404, headers: HEADERS })
  // The screen: a dev server while you work on it, else a built UI, else page.html.
  const dev = process.env.UI_DEV_URL
  if (dev) {
    if (r.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      const protocol = r.headers.get('sec-websocket-protocol') ?? ''
      const target = new URL(url.pathname + url.search, dev)
      target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:'
      const first = protocol.split(',')[0]?.trim()
      if (s.upgrade(r, { data: { target: target.href, protocols: protocol ? protocol.split(',').map((p) => p.trim()) : [], waiting: [] }, headers: first ? { 'sec-websocket-protocol': first } : {} })) return undefined
      return new Response('could not open a socket\n', { status: 400, headers: HEADERS })
    }
    return proxy(r, url, dev)
  }
  const dist = built()
  if (dist) return file(dist, url.pathname, r.method === 'HEAD')
  if (url.pathname === '/') return new Response(readFileSync(join(import.meta.dir, 'page.html')), { headers: { ...HEADERS, 'content-type': 'text/html; charset=utf-8' } })
  return new Response('there is nothing here\n', { status: 404, headers: HEADERS })
}

async function asked(r: Request): Promise<{ tool: string, input?: object }> {
  try { const b = await r.json() as any; return { tool: String(b?.tool ?? ''), input: b?.input } } catch { return { tool: '' } }
}

function events(r: Request, to: Set<ReadableStreamDefaultController<string>>): Response {
  let mine: ReadableStreamDefaultController<string>
  const body = new ReadableStream<string>({ start(c) { mine = c; to.add(c); c.enqueue(': open\n\n') }, cancel() { to.delete(mine) } })
  r.signal.addEventListener('abort', () => to.delete(mine))
  return new Response(body.pipeThrough(new TextEncoderStream()), { headers: { ...HEADERS, 'content-type': 'text/event-stream' } })
}

/** A tool's answer as it comes: each piece, then { done, value }, or { error }. Leaving stops the call at its next piece. */
function stream(r: Request, tool: string, input: object): Response {
  const body = new ReadableStream<string>({
    async start(c) {
      const out = (m: object) => { try { c.enqueue(`data: ${JSON.stringify(m)}\n\n`) } catch {} }
      if (!kit.pieces) {
        // An older kit: the whole answer at once.
        try { out({ done: true, value: shown(await call(tool, input, { from: 'a person', signal: r.signal })) ?? null }) } catch (e) { out({ error: (e as Error).message }) }
        try { c.close() } catch {}
        return
      }
      const parts: AsyncGenerator<any, any> = kit.pieces(tool, input, { from: 'a person' })
      try {
        for (;;) {
          if (r.signal.aborted) { await parts.return(undefined); break }
          const { done, value } = await parts.next()
          if (done) { out({ done: true, value: shown(value) ?? null }); break }
          out({ piece: shown(value) ?? null })
        }
      } catch (e) { out({ error: (e as Error).message }) }
      try { c.close() } catch {}
    },
  })
  return new Response(body.pipeThrough(new TextEncoderStream()), { headers: { ...HEADERS, 'content-type': 'text/event-stream' } })
}

/** The folder of a built UI, if there is one: dist/ beside this file, or ui/dist/ in the app. */
function built(): string | undefined {
  const places = [join(import.meta.dir, 'dist')]
  try { if (kit.appDir) places.push(join(kit.appDir(), 'ui', 'dist')) } catch {}
  return places.find((d) => existsSync(join(d, 'index.html')))
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.map': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
}

/** A file of the built UI. Paths that are not files there get index.html, so the UI's own router can show them; nothing outside the folder is given. */
function file(dist: string, pathname: string, head: boolean): Response {
  const root = resolve(dist)
  let path: string
  try { path = decodeURIComponent(pathname) } catch { return new Response('bad path\n', { status: 400, headers: HEADERS }) }
  if (path.includes('\0')) return new Response('bad path\n', { status: 400, headers: HEADERS })
  let at = resolve(root, '.' + path)
  if (at !== root && !at.startsWith(root + sep)) return new Response('not there\n', { status: 403, headers: HEADERS })
  let found = false
  try { found = statSync(at).isFile() } catch {}
  if (!found) {
    // A missing asset is a 404; any other path is a route of the UI.
    if (extname(path) && extname(path) !== '.html') return new Response('there is nothing here\n', { status: 404, headers: HEADERS })
    at = join(root, 'index.html')
  }
  const type = TYPES[extname(at).toLowerCase()] ?? 'application/octet-stream'
  return new Response(head ? null : Bun.file(at), { headers: { ...HEADERS, 'content-type': type, 'x-content-type-options': 'nosniff' } })
}

/** A request for the screen, passed on to the UI's dev server, without the key. */
async function proxy(r: Request, url: URL, dev: string): Promise<Response> {
  const target = new URL(url.pathname + url.search, dev)
  const headers = new Headers(r.headers)
  for (const h of ['cookie', 'host', 'origin', 'referer', 'accept-encoding']) headers.delete(h)
  try {
    const got = await fetch(target, { method: r.method, headers, redirect: 'manual', signal: r.signal })
    const back = new Headers(got.headers)
    for (const h of ['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'set-cookie']) back.delete(h)
    back.set('referrer-policy', 'no-referrer')
    back.set('x-frame-options', 'DENY')
    return new Response(got.body, { status: got.status, statusText: got.statusText, headers: back })
  } catch (e) {
    return new Response(`The UI dev server at ${dev} did not answer: ${(e as Error).message}\n`, { status: 502, headers: { ...HEADERS, 'content-type': 'text/plain; charset=utf-8' } })
  }
}

/** A websocket of the dev server (for hot reload), relayed both ways. */
interface Upstream { target: string, protocols: string[], waiting: (string | Buffer)[], up?: WebSocket }
const relay: import('bun').WebSocketHandler<Upstream> = {
  open(ws) {
    const up = new WebSocket(ws.data.target, ws.data.protocols)
    ws.data.up = up
    up.binaryType = 'arraybuffer'
    up.onopen = () => { for (const m of ws.data.waiting.splice(0)) up.send(m) }
    up.onmessage = (e) => { try { ws.send(typeof e.data === 'string' ? e.data : new Uint8Array(e.data as ArrayBuffer)) } catch {} }
    up.onclose = (e) => { try { ws.close(e.code === 1005 || e.code === 1006 ? 1000 : e.code, e.reason) } catch {} }
    up.onerror = () => { try { ws.close(1011, 'dev server socket failed') } catch {} }
  },
  message(ws, m) {
    const up = ws.data.up
    if (up?.readyState === WebSocket.OPEN) up.send(m)
    else ws.data.waiting.push(m)
  },
  close(ws) { try { ws.data.up?.close() } catch {} },
}

/** A picture that a tool gives as a file, as something a page can show. */
function shown(v: any): any {
  if (Array.isArray(v)) return v.map(shown)
  if (v?.type !== 'image' || !(v.file || v.data)) return v
  const kind = v.mimeType ?? `image/${(v.file ?? 'x.png').split('.').pop().toLowerCase().replace('jpg', 'jpeg').replace('svg', 'svg+xml')}`
  return { image: `data:${kind};base64,${v.data ?? readFileSync(v.file).toString('base64')}` }
}

/** The browser SDK, at /sdk.js: `import { call, stream, onEvent } from '/sdk.js'`. Same origin, so the cookie goes with each request. */
const SDK = `// Liquid UI Bridge: talk to the app's tools from any page served by the web plugin.
const json = async (r) => { const t = await r.text(); try { return JSON.parse(t) } catch { throw new Error(t || r.statusText) } }
const answer = (r) => { if (r && r.error !== undefined) throw new Error(r.error); return r ? r.value : undefined }
/** Calls a tool and gives its answer. Throws with the tool's own words when it fails. */
export const call = async (tool, input = {}) => answer(await json(await fetch('/api/call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool, input }) })))
export const use = call
/** Calls a tool whose answer comes in pieces: onPiece(piece) for each, then the answer. { signal } stops it. */
export async function stream(tool, input = {}, onPiece = () => {}, { signal } = {}) {
  const r = await fetch('/api/stream', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool, input }), signal })
  if (!r.ok || !(r.headers.get('content-type') || '').startsWith('text/event-stream')) return answer(await json(r))
  const read = r.body.pipeThrough(new TextDecoderStream()).getReader()
  let rest = ''
  for (;;) {
    const { done, value } = await read.read()
    if (done) throw new Error('the stream ended without an answer')
    rest += value
    let at
    while ((at = rest.indexOf('\\n\\n')) >= 0) {
      const block = rest.slice(0, at); rest = rest.slice(at + 2)
      const data = block.split('\\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\\n')
      if (!data) continue
      const m = JSON.parse(data)
      if (m.error !== undefined) { read.cancel().catch(() => {}); throw new Error(m.error) }
      if (m.done) { read.cancel().catch(() => {}); return m.value }
      if ('piece' in m) onPiece(m.piece)
    }
  }
}
let source, handlers = new Set()
/** handler({ hook, value }) for liquid.changed, liquid.told, liquid.plugin.ended, liquid.contributions.changed. Gives a function that stops it. */
export function onEvent(handler) {
  handlers.add(handler)
  if (!source) {
    source = new EventSource('/api/events')
    source.onmessage = (e) => { let m; try { m = JSON.parse(e.data) } catch { return } for (const h of handlers) try { h(m) } catch (err) { console.error(err) } }
  }
  return () => { handlers.delete(handler); if (!handlers.size && source) { source.close(); source = undefined } }
}
/** Live state of the app: { programs, calls, contributions }. */
export const inspect = async () => { const r = await json(await fetch('/api/inspect')); if (r && r.error !== undefined) throw new Error(r.error); return r }
/** UI panels that plugins contribute (kind "ui.panel"). */
export const panels = async () => json(await fetch('/api/panels'))
/** The tools a page may call. */
export const tools = async () => json(await fetch('/api/tools'))
`
