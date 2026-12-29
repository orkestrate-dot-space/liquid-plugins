// The one place where this app reaches files and programs. Another plugin with these tools can take its place.
import { piece, stopped } from 'liquid'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** The text of a file. @readonly */
export const read = ({ path }: { path: string }) => readFile(path, 'utf8')

/** Writes a file, and the folders it needs. */
export async function write({ path, text }: { path: string, text: string }) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

/** What is in a folder. A folder's name ends in /. @readonly */
export const list = async ({ path }: { path: string }) => (await readdir(path, { withFileTypes: true })).map((e) => e.name + (e.isDirectory() ? '/' : '')).sort()

/** The size of a file and when it was changed, or null when it is not there. @readonly */
export const about = ({ path }: { path: string }) => stat(path).then((s) => ({ bytes: s.size, changed: s.mtime.toISOString(), folder: s.isDirectory() }), () => null)

/** Removes a file. A folder only with `all`. */
export const remove = ({ path, all }: { path: string, all?: boolean }) => rm(path, { recursive: all ?? false })

/** Runs a program and gives what it wrote and its exit code. What it writes also comes in pieces, as it is written. */
export async function run({ command, folder, input }: { /** The program and its arguments. */ command: string[], folder?: string, /** What it reads. */ input?: string }) {
  const p = Bun.spawn(command, { cwd: folder, stdin: input === undefined ? 'ignore' : new Blob([input]), stdout: 'pipe', stderr: 'pipe', signal: stopped() })
  const all = async (from: ReadableStream<Uint8Array>): Promise<string> => {
    let text = ''
    const read = new TextDecoder()
    for await (const c of from) { const t = read.decode(c, { stream: true }); text += t; piece(t) }
    return text
  }
  const [out, err] = await Promise.all([all(p.stdout), all(p.stderr)])
  return { out, err, code: await p.exited }
}
