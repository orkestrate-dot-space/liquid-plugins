# liquid-plugins

Official companion plugin monorepo for [Liquid](https://github.com/orkestrate-dot-space/liquid).

Liquid itself ships as a zero-dependency native Rust microkernel. Everything else — language builders, storage/history backends, transport adapters, live object handles, pub/sub buses, app building blocks, and editable CLI command overrides — lives here as ordinary plugins speaking JSON-RPC 2.0 (`protocolVersion: 2`).

## Installing a plugin

```sh
# Short name (resolves against orkestrate-dot-space/liquid-plugins)
APP add storage
APP add handles
APP add bus

# Pin to a tag, branch, or commit
APP add storage@v0.1.0

# Explicit monorepo subpath
APP add https://github.com/orkestrate-dot-space/liquid-plugins#handles
APP add https://github.com/orkestrate-dot-space/liquid-plugins#handles@v0.1.0

# Override a built-in CLI command globally (-g) in any language
liquid add -g update
```

## Catalog

### Builders (`"role": "builder"`)

| Plugin | Runtime / Match | What it does |
|---|---|---|
| [`typescript/`](typescript/) | `bun` (`index.ts`, `server.ts`) | TypeScript builder + JSON-RPC 2.0 kit |
| [`python/`](python/) | `python3` (`index.py`, `server.py`) | Python builder + JSON-RPC 2.0 kit |
| [`blood/`](blood/) | `blood` (`package.blood`) | Blood native builder + JSON-RPC 2.0 kit |

### Cross-process primitives (pure plugins, 0 core LOC)

| Plugin | What it does |
|---|---|
| [`handles/`](handles/) | Lease and refcount registry for live cross-process objects (`{ $handle, owner, instance, type, methods, shm? }`), direct 2-hop `<owner>.__handle_call`, `/dev/shm` convention, auto-cleanup on `liquid.plugin.ended` |
| [`bus/`](bus/) | Cordis-style scoped pub/sub topic bus with wildcard matching (`*`, `**`) and auto-cleanup on `liquid.plugin.ended` |

### Core backends (`"role": "storage"` / `"role": "history"`)

| Plugin | What it does |
|---|---|
| [`storage/`](storage/) | Human-readable JSON file storage backend |
| [`history/`](history/) | Folder-based app source version history backend |

### App building blocks

| Plugin | Languages | What it does |
|---|---|---|
| [`http/`](http/) | TypeScript | Streamable HTTP MCP transport (`127.0.0.1:7337/mcp`) |
| [`web/`](web/) | TypeScript | Browser UI for interacting with an app |
| [`files/`](files/) | TypeScript | Read/write files and run helper programs |
| [`pipes/`](pipes/) | TypeScript, Blood | Pipe/stream composition examples |
| [`memory/`](memory/) | TypeScript, Python, Blood | Key/value memory examples across languages |

### Kits & Starter Templates

| Path | What it does |
|---|---|
| [`rust/`](rust/) | Zero-dependency Stage 0 Rust JSON-RPC 2.0 kit (`kit.rs`) + `plugin.json` `"keep"` guide |
| [`templates/default/`](templates/default/) | Self-contained stateful Python JSON-RPC 2.0 starter app with smoke test (`liquid init APP --template default`) |
| [`templates/typescript/`](templates/typescript/) | Self-contained TypeScript starter app with bundled builder + smoke test (`liquid init APP --template typescript`) |

See [`registry.json`](registry.json) for the machine-readable catalog read by `liquid search`.

### Editable CLI command overrides (for `liquid -g`)

Liquid ships native Rust defaults for every CLI command so no runtime is required. Install any of these into `-g` (`apps/liquid`) to customize the command live:

`apply/`, `install/`, `list/`, `remove/`, `run/`, `uninstall/`, `update/`

Use `--original` on any command to bypass `-g` and run Liquid's built-in Rust implementation directly.

## Repo layout

Every top-level folder is either a standalone plugin (with `plugin.json` at its root) or a multi-language plugin folder (e.g., `memory/typescript/`, `memory/python/`, `memory/blood/`).
