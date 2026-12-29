# `handles` — Cross-Process Live Object Handles

A pure Liquid plugin (**0 core LOC**) that tracks leases and reference counts for live objects owned by another plugin process (PTYs, DB cursors, GPU buffers, browser pages, open sockets, etc.).

## Handle reference format

```json
{
  "$handle": "h_3f9a1c2d4e5f6a7b",
  "owner": "pty",
  "instance": "inst_42",
  "type": "TerminalSession",
  "methods": ["write", "resize", "kill"],
  "shm": "/dev/shm/liquid-pty-3f9a1c2d"
}
```

| Field | Purpose |
|---|---|
| `$handle` | Unique opaque handle ID |
| `owner` | Name of the plugin that owns the live resource |
| `instance` | The owner's own name for its running program or session |
| `type` | Human/agent-readable type label |
| `methods` | Methods exposed via `<owner>.__handle_call` |
| `shm` | Optional `/dev/shm` path for zero-copy bulk data (see below) |

## Tools

- `handles.mint({ owner, instance, type, methods, holder?, holderInstance?, shm?, ttlMs?, id? })` — create a handle with refcount 1.
- `handles.retain({ handle, holder?, holderInstance?, ttlMs? })` — increment refcount for a holder.
- `handles.release({ handle, holder?, all? })` — decrement refcount (removes lease at 0 and calls `<owner>.__handle_drop` best-effort).
- `handles.list({ owner?, holder?, type? })` — list active non-expired handles and holder counts.

## Direct 2-hop calls (`__handle_call`)

After receiving a `HandleRef`, callers **do not** route method calls through `handles`. They call the owner directly (2 hops: caller → core → owner), keeping `handles` strictly off the hot path:

- The owner exposes `<owner>.__handle_call` with **`"internal": true`** (so it never leaks to MCP agents' `tools/list`).
- Optionally, the owner exposes `<owner>.__handle_drop` with **`"internal": true`** to free the resource when `handles` reports refcount 0 or holder exit.

```ts
// Owner plugin (e.g. pty/index.ts)
export async function __handle_call({ handle, method, args }: { handle: string, method: string, args: unknown[] }) {
  const session = sessions.get(handle)
  if (!session) throw new Error(`handle ${handle} is no longer open`)
  return await (session as any)[method](...(args ?? []))
}

export async function __handle_drop({ handle }: { handle: string }) {
  sessions.get(handle)?.kill()
  sessions.delete(handle)
}
```

## Copy-paste `Proxy` helper

```ts
import { call } from 'liquid'

export function handleProxy<T extends Record<string, (...args: any[]) => Promise<any>>>(ref: {
  $handle: string
  owner: string
  methods: string[]
}): T {
  const allowed = new Set(ref.methods)
  return new Proxy({} as T, {
    get(_target, prop) {
      if (typeof prop !== 'string') return undefined
      if (prop === 'then') return undefined
      if (allowed.size > 0 && !allowed.has(prop)) {
        throw new Error(`handle ${ref.$handle} (${ref.owner}) does not expose method "${prop}"`)
      }
      return (...args: unknown[]) => call(`${ref.owner}.__handle_call`, {
        handle: ref.$handle,
        method: prop,
        args,
      })
    },
  })
}
```

## `/dev/shm` buffer convention

For high-frequency binary payloads (PTY output, audio/video frames, large blobs), never push raw bytes through NDJSON JSON-RPC lines. Instead:

1. The owner creates a file under `/dev/shm/liquid-<owner>-<handle-id>` (or a ring buffer mapping with fixed header `{ writeOffset, readOffset, capacity }`).
2. Pass its path in the handle's `shm` field.
3. Readers mmap/open the file directly; use lightweight JSON-RPC notifications (`events/emit`) only as wakeups/watermarks.
4. When `<owner>.__handle_drop` runs (or on `liquid.plugin.ended`), the owner unlinks the `/dev/shm` file.

## Automatic cleanup (`liquid.plugin.ended`)

Needs a Liquid and a `typescript` builder of 0.3.0 or newer: `APP update typescript`.

A handle belongs to the running program that minted it, and a lease to the one that holds it:

- **The one that minted it** stops, crashes or is replaced: the handle is deleted. What a new version minted stays.
- **One that holds it** stops, crashes or is replaced: its leases are let go, and the others keep theirs. When none is left, the handle is deleted and `<owner>.__handle_drop` is called best-effort.

After a restart of Liquid, all of that is gone too. What an agent or the command line minted or holds stays until it is released or its `ttlMs` passes. `owner`, `instance`, `holder` and `holderInstance` are labels, for calls and for finding a handle.

`handles.release` from a plugin lets go of that plugin's own leases. To let go of another program's, name its `holder`.
