// Pure plugin for cross-process live object handles (0 core LOC).
// Owners mint lease-tracked refs; callers call <owner>.__handle_call directly (2 hops).
// Core's liquid.plugin.ended hook automatically cleans up handles when an owner or holder ends.
import { call, caller, state } from 'liquid'
import { randomUUID } from 'node:crypto'

export interface HandleRef {
  $handle: string
  owner: string
  instance: string
  type: string
  methods: string[]
  shm?: string
}

interface HolderLease {
  instance?: string
  count: number
  expiresAt?: number
}

interface LeaseRecord {
  ref: HandleRef
  holders: Record<string, HolderLease>
  createdAt: number
  ttlMs?: number
}

const leases = state<LeaseRecord>('handles')

function nowMs(): number {
  return Date.now()
}

function isExpired(lease: LeaseRecord, now: number): boolean {
  const entries = Object.values(lease.holders)
  if (entries.length === 0) return true
  return entries.every((h) => h.expiresAt !== undefined && h.expiresAt <= now)
}

function pruneHolders(lease: LeaseRecord, now: number): { active: Record<string, HolderLease>, pruned: number } {
  const active: Record<string, HolderLease> = {}
  let pruned = 0
  for (const [holder, entry] of Object.entries(lease.holders)) {
    if (entry.count <= 0 || (entry.expiresAt !== undefined && entry.expiresAt <= now)) {
      pruned += 1
    } else {
      active[holder] = entry
    }
  }
  return { active, pruned }
}

function totalRefcount(holders: Record<string, HolderLease>): number {
  let sum = 0
  for (const h of Object.values(holders)) sum += h.count
  return sum
}

async function notifyOwnerDrop(ref: HandleRef, reason: string): Promise<void> {
  try {
    await call(`${ref.owner}.__handle_drop`, {
      handle: ref.$handle,
      instance: ref.instance,
      reason,
    })
  } catch {
    // Owner may already be gone or may not implement __handle_drop.
  }
}

/** Mint a new handle ref with initial refcount 1 assigned to `holder` (defaults to the caller). */
export async function mint(input: {
  owner: string
  instance: string
  type: string
  methods: string[]
  holder?: string
  holderInstance?: string
  shm?: string
  ttlMs?: number
  id?: string
}): Promise<{ ref: HandleRef, holder: string, refcount: number }> {
  if (!input.owner || !input.instance || !input.type) {
    throw new Error('handles.mint requires owner, instance, and type')
  }
  const id = input.id ?? `h_${randomUUID().replace(/-/g, '').slice(0, 16)}`
  const ref: HandleRef = {
    $handle: id,
    owner: input.owner,
    instance: input.instance,
    type: input.type,
    methods: Array.isArray(input.methods) ? input.methods : [],
    ...(input.shm ? { shm: input.shm } : {}),
  }
  const holder = input.holder ?? caller()
  const now = nowMs()
  const ttlMs = typeof input.ttlMs === 'number' && input.ttlMs > 0 ? input.ttlMs : undefined
  const record: LeaseRecord = {
    ref,
    holders: {
      [holder]: {
        ...(input.holderInstance ? { instance: input.holderInstance } : {}),
        count: 1,
        ...(ttlMs ? { expiresAt: now + ttlMs } : {}),
      },
    },
    createdAt: now,
    ...(ttlMs ? { ttlMs } : {}),
  }
  await leases.set(id, record)
  return { ref, holder, refcount: 1 }
}

/** Retain an existing handle ref for a holder, incrementing its refcount. */
export async function retain(input: {
  handle: string
  holder?: string
  holderInstance?: string
  ttlMs?: number
}): Promise<{ ref: HandleRef, holder: string, refcount: number }> {
  if (!input.handle) throw new Error('handles.retain requires handle')
  const holder = input.holder ?? caller()
  const now = nowMs()
  let result: { ref: HandleRef, refcount: number } | undefined

  await leases.update(input.handle, (current) => {
    if (!current || isExpired(current, now)) {
      throw new Error(`handle ${input.handle} is unknown or expired`)
    }
    const { active } = pruneHolders(current, now)
    const prev = active[holder]
    const ttlMs = typeof input.ttlMs === 'number' && input.ttlMs > 0 ? input.ttlMs : current.ttlMs
    active[holder] = {
      instance: input.holderInstance ?? prev?.instance,
      count: (prev?.count ?? 0) + 1,
      ...(ttlMs ? { expiresAt: now + ttlMs } : {}),
    }
    const updated: LeaseRecord = { ...current, holders: active }
    result = { ref: current.ref, refcount: totalRefcount(active) }
    return updated
  })

  if (!result) throw new Error(`handle ${input.handle} is unknown`)
  return { ref: result.ref, holder, refcount: result.refcount }
}

/** Release one (or all, if `all: true`) leases held by `holder` on a handle. */
export async function release(input: {
  handle: string
  holder?: string
  all?: boolean
}): Promise<{ handle: string, holder: string, released: boolean, remaining: number, dropped: boolean }> {
  if (!input.handle) throw new Error('handles.release requires handle')
  const holder = input.holder ?? caller()
  const now = nowMs()
  const existing = await leases.get(input.handle)
  if (!existing) {
    return { handle: input.handle, holder, released: false, remaining: 0, dropped: false }
  }

  let released = false
  let dropped = false
  let remaining = 0
  let droppedRef: HandleRef | undefined

  const updated = await leases.update(input.handle, (current) => {
    if (!current) return existing
    const { active } = pruneHolders(current, now)
    const entry = active[holder]
    if (entry) {
      released = true
      if (input.all || entry.count <= 1) {
        delete active[holder]
      } else {
        active[holder] = { ...entry, count: entry.count - 1 }
      }
    }
    remaining = totalRefcount(active)
    if (remaining === 0) {
      dropped = true
      droppedRef = current.ref
    }
    return { ...current, holders: active }
  })

  if (dropped || isExpired(updated, now)) {
    await leases.remove(input.handle)
    if (droppedRef) void notifyOwnerDrop(droppedRef, 'refcount-zero')
  }

  return { handle: input.handle, holder, released, remaining, dropped }
}

/** List active non-expired handles, optionally filtered by owner, holder, or type. */
export async function list(input: {
  owner?: string
  holder?: string
  type?: string
} = {}): Promise<{ handles: { ref: HandleRef, refcount: number, holders: Record<string, HolderLease>, createdAt: number }[] }> {
  const now = nowMs()
  const rows = await leases.all()
  const out: { ref: HandleRef, refcount: number, holders: Record<string, HolderLease>, createdAt: number }[] = []

  for (const { key, value } of rows) {
    if (isExpired(value, now)) {
      await leases.remove(key)
      continue
    }
    const { active } = pruneHolders(value, now)
    const refcount = totalRefcount(active)
    if (refcount === 0) {
      await leases.remove(key)
      continue
    }
    if (input.owner && value.ref.owner !== input.owner) continue
    if (input.type && value.ref.type !== input.type) continue
    if (input.holder && !active[input.holder]) continue
    out.push({ ref: value.ref, refcount, holders: active, createdAt: value.createdAt })
  }
  return { handles: out }
}

/**
 * Automatic cleanup when a plugin instance exits, crashes, or hot-reloads.
 * - Handles owned by the ended instance are deleted.
 * - Leases held by the ended instance are dropped; if refcount hits 0, the owner is notified.
 */
export async function on({ hook, value }: { hook: string, value: any }): Promise<any> {
  if (hook !== 'liquid.plugin.ended') return value
  const endedPlugin: string | undefined = value?.plugin ?? value?.name
  const endedInstance: string | undefined = value?.instance ?? value?.instanceId
  if (!endedPlugin) return value

  const rows = await leases.all()
  let removedOwned = 0
  let releasedHeld = 0

  for (const { key, value: lease } of rows) {
    const ownerMatches = lease.ref.owner === endedPlugin && (!endedInstance || lease.ref.instance === endedInstance)
    if (ownerMatches) {
      await leases.remove(key)
      removedOwned += 1
      continue
    }

    const entry = lease.holders[endedPlugin]
    const holderMatches = entry && (!endedInstance || !entry.instance || entry.instance === endedInstance)
    if (holderMatches) {
      const nextHolders = { ...lease.holders }
      delete nextHolders[endedPlugin]
      releasedHeld += 1
      const remaining = totalRefcount(nextHolders)
      if (remaining === 0) {
        await leases.remove(key)
        void notifyOwnerDrop(lease.ref, `holder-ended:${endedPlugin}`)
      } else {
        await leases.set(key, { ...lease, holders: nextHolders })
      }
    }
  }

  return { ...(value ?? {}), handlesCleaned: { removedOwned, releasedHeld } }
}
