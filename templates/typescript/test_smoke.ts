const liquid = process.env.LIQUID ?? 'liquid'

function runTool(...args: string[]): string {
  const proc = Bun.spawnSync([liquid, ...args], { stdout: 'pipe', stderr: 'pipe' })
  if (proc.exitCode !== 0) {
    throw new Error(`${args.join(' ')} failed (${proc.exitCode}): ${proc.stderr.toString() || proc.stdout.toString()}`)
  }
  return proc.stdout.toString().trim()
}

runTool('start')

const saved = runTool('call', 'notes.save', '--key', 'hello', '--text', 'world')
if (!saved.includes('hello')) throw new Error(`unexpected save output: ${JSON.stringify(saved)}`)

const got = runTool('call', 'notes.get', '--key', 'hello')
if (got !== 'world') throw new Error(`expected 'world', got ${JSON.stringify(got)}`)

const listed = JSON.parse(runTool('call', 'notes.list')) as { key: string, value: string }[]
if (!listed.some((item) => item.key === 'hello' && item.value === 'world')) {
  throw new Error(`expected hello=world in ${JSON.stringify(listed)}`)
}

console.log('smoke ok')
