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

Needs a Liquid and a `typescript` builder of 0.3.0 or newer: `APP update typescript`.

A subscription belongs to the running program that made it. When that program stops, crashes or is replaced by a new version, `bus` removes its subscriptions, and what the new version subscribed to in `start()` stays. After a restart of Liquid, the ones from before are gone too. Subscribe in `start()`, and there is nothing to clean up.

What an agent or the command line subscribed to stays until `bus.unsubscribe`. `plugin` and `instance` are only labels to find a subscription by.

## High-frequency streaming note

For LLM token streams or live UI updates, coalesce bursts into 50–100ms chunks before calling `bus.publish`, rather than sending thousands of individual NDJSON frames per second through the host. For raw binary or PTY streams, prefer a `/dev/shm` ring buffer (see `../handles/README.md`) and use `bus.publish` only for lightweight wakeup notifications.
