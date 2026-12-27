# Writing direct Stage 0 plugins in Rust

Liquid can run a compiled Rust binary directly as a Stage 0 plugin with zero builder. Drop `kit.rs` next to `main.rs` for a zero-dependency JSON-RPC 2.0 (`protocolVersion: 2`) loop with `state_read`, `state_write`, `state_list`, `call`, `data_dir`, and `app_dir`.

## `plugin.json`

```json
{
  "build": ["rustc", "--edition=2021", "-O", "main.rs", "-o", "hello"],
  "run": ["./hello"],
  "keep": ["hello"]
}
```

> **IMPORTANT `keep` rule:** `build` runs in `plugins/<name>/`, and the default `"keep"` is `["."]`.
> If you use Cargo (`"build": ["cargo", "build", "--release"]`), **always** set `"keep": ["target/release/<bin>"]` so the entire `target/` directory isn't copied into `data/programs/<hash>/`!

## Minimal `main.rs`

```rust
#[path = "kit.rs"]
mod kit;
use kit::{obj, s, Host, J};

fn main() {
    let tools = J::Arr(vec![obj(vec![
        ("name", s("hello.greet")),
        ("description", s("Returns a greeting.")),
        ("input", obj(vec![
            ("type", s("object")),
            ("properties", obj(vec![("name", obj(vec![("type", s("string"))]))])),
        ])),
    ])]);

    Host::stdio().serve(tools, |_host, name, args| match name {
        "hello.greet" => {
            let who = args.get("name").as_str().unwrap_or("world");
            Ok(s(&format!("hello, {who}")))
        }
        _ => Err(format!("unknown tool: {name}")),
    });
}
```

- Print logs/debug output to `stderr` (`eprintln!`), never `stdout` (which carries JSON-RPC 2.0 lines).
- `host.state_read`, `host.state_write`, `host.state_list`, and `host.call` skip interleaved notifications while waiting for the host's response.
- Verify without making changes live: `liquid check`.
