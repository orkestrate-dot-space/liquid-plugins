# `bus` — Scoped Pub/Sub Topic Bus

A Cordis-style scoped pub/sub plugin built on Liquid's Level 0 primitives (`liquid.plugin.ended` + `tools/call` + durable `state`). Subscriptions are automatically cleaned up whenever a subscribing plugin exits, crashes, or hot-swaps.

## Tools

- `bus.subscribe({ topic, tool, plugin?, instance?, once? })` — subscribe a tool to an exact or wildcard topic. `plugin` defaults to `caller()`.
- `bus.unsubscribe({ id?, topic?, plugin?, tool? })` — remove matching subscription(s).
- `bus.publish({ topic, payload?, sync? })` — fan out to all matching subscribers (concurrent by default, or sequential with `sync: true`). `once: true` subscriptions are removed after delivery.
- `bus.topics({ prefix? })` — list active topics and their subscriber counts.

## Wildcard matching

| Pattern | Matches |
|---|---|
| `swarm.post` | Exact topic `swarm.post` |
| `swarm.*` | Single segment (`swarm.post`, `swarm.stop`, not `swarm.a.b`) |
| `swarm.**` | Any depth (`swarm`, `swarm.post`, `swarm.lane.1.token`) |
| `*` | Every topic |

## Automatic cleanup (`liquid.plugin.ended`)

`bus` subscribes to `liquid.plugin.ended`. When a plugin instance stops, crashes, or reloads, every subscription registered under that `(plugin, instance)` is removed automatically — preventing dead-subscriber errors and leaked listeners across hot-swaps.

## High-frequency streaming note

For LLM token streams or live UI updates, coalesce bursts into 50–100ms chunks before calling `bus.publish`, rather than sending thousands of individual NDJSON frames per second through the host. For raw binary or PTY streams, prefer a `/dev/shm` ring buffer (see `../handles/README.md`) and use `bus.publish` only for lightweight wakeup notifications.
