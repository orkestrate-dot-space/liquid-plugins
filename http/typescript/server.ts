// Another way in for agents: MCP over HTTP, beside `liquid mcp`. https://modelcontextprotocol.io, "Streamable HTTP".
import { call, folder } from 'liquid'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PORT = Number(process.env.LIQUID_HTTP_PORT ?? 7337)
/** Only this computer. Anyone who gets in can do what your user can, so think before you open it to others. */
const HOST = '127.0.0.1'
const VERSIONS = ['2025-03-26', '2025-06-18', '2025-11-25']

let server: ReturnType<typeof Bun.serve>
let key = ''
/** The open streams, through which agents hear of things without asking. */
const listeners = new Set<ReadableStreamDefaultController<string>>()
const running = new Map<string, AbortController>()

export function start() {
  // Other programs and web pages on this computer do not know the key.
  const file = join(folder(), 'key')
  if (!existsSync(file)) writeFileSync(file, randomBytes(24).toString('hex'), { mode: 0o600 })
  key = readFileSync(file, 'utf8').trim()
  server = Bun.serve({ port: PORT, hostname: HOST, idleTimeout: 0, fetch: serve })
}

/** Where agents connect, and what they have to send with it. */
export const address = () => ({ url: `http://${HOST}:${server.port}/mcp`, header: `Authorization: Bearer ${key}` })

export function on({ hook, value }: { hook: string, value: any }) {
  if (hook === 'liquid.told') say({ method: 'notifications/message', params: { level: 'notice', logger: value.plugin, data: value.text } })
  else say({ method: 'notifications/tools/list_changed' })
}
function say(m: object): void {
  for (const l of listeners) try { l.enqueue(event(m)) } catch { listeners.delete(l) }
}
const event = (m: object): string => `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', ...m })}\n\n`

function allowed(r: Request): boolean {
  const got = Buffer.from((r.headers.get('authorization') ?? '').replace(/^Bearer /i, ''))
  return got.length === key.length && timingSafeEqual(got, Buffer.from(key))
}

async function serve(r: Request): Promise<Response> {
  if (new URL(r.url).pathname !== '/mcp') return new Response('Agents connect at /mcp.\n', { status: 404 })
  // A web page that someone has open must not reach this.
  const from = r.headers.get('origin')
  if (from && !['localhost', '127.0.0.1'].includes(new URL(from).hostname)) return new Response('not from there\n', { status: 403 })
  if (!allowed(r)) return new Response('The tool http.address says which key to send.\n', { status: 401 })
  if (r.method === 'GET') return listen(r)
  if (r.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'GET, POST' } })
  let m: any
  try { m = await r.json() } catch { return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'not JSON' } }, { status: 400 }) }
  const agent = r.headers.get('mcp-session-id') ?? `http-${randomBytes(4).toString('hex')}`
  if (m.method === 'notifications/cancelled') running.get(`${agent} ${m.params?.requestId}`)?.abort()
  if (m.id === undefined) return new Response(null, { status: 202 })
  const headers = { 'mcp-session-id': agent }
  try {
    return Response.json({ jsonrpc: '2.0', id: m.id, result: await answer(m, agent) }, { headers })
  } catch (e) {
    return Response.json({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: (e as Error).message } }, { headers })
  }
}

function listen(r: Request): Response {
  let mine: ReadableStreamDefaultController<string>
  const body = new ReadableStream<string>({
    start(c) { mine = c; listeners.add(c); c.enqueue(': open\n\n') },
    cancel() { listeners.delete(mine) },
  })
  r.signal.addEventListener('abort', () => listeners.delete(mine))
  return new Response(body.pipeThrough(new TextEncoderStream()), { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
}

async function answer(m: any, agent: string): Promise<object> {
  switch (m.method) {
    case 'initialize': return {
      protocolVersion: VERSIONS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : VERSIONS.at(-1),
      capabilities: { tools: { listChanged: true }, logging: {} },
      serverInfo: { name: 'liquid', version: '1' },
      instructions: await call('liquid.about', { from: agent }),
    }
    case 'ping': case 'logging/setLevel': return {}
    case 'tools/list': return { tools: (await tools()).map((t) => ({ name: t.name, description: t.description, inputSchema: t.input, ...(t.readOnly ? { annotations: { readOnlyHint: true } } : {}) })) }
    case 'tools/call': {
      const tool = (await tools()).find((t) => t.name === m.params?.name)
      if (!tool) throw new Error(`there is no tool ${m.params?.name}`)
      const stop = new AbortController()
      running.set(`${agent} ${m.id}`, stop)
      try {
        const value = await call(tool.tool, m.params.arguments ?? {}, { from: agent, signal: stop.signal })
        return { content: content(value) }
      } catch (e) {
        return { content: [{ type: 'text', text: (e as Error).message }], isError: true }
      } finally { running.delete(`${agent} ${m.id}`) }
    }
    default: throw new Error(`no method ${m.method}`)
  }
}
/** The tools as Liquid shows them to agents: `name` for the agent, `tool` to call it by. */
const tools = (): Promise<{ name: string, tool: string, description: string, input: object, readOnly?: boolean }[]> => call('liquid.tools')

/** Pictures go on as they are, everything else as text. */
function content(v: any): object[] {
  const all = Array.isArray(v) && v.length ? v : [v]
  if (!all.every((x) => x?.type === 'text' || x?.type === 'image')) return [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }]
  return all.map((x) => x.file ? { type: 'image', mimeType: x.mimeType ?? `image/${x.file.split('.').pop().replace('jpg', 'jpeg')}`, data: readFileSync(x.file).toString('base64') } : x)
}
