# Writing plugins in Blood

Needs Blood 0.0.22 and Clang 16 or newer on the `PATH`. `liquid.json` says `"language": "blood"`.

    plugins/greet/package.blood    Package { name: "greet", deps: [Dep { name: "liquid" }] }
    plugins/greet/server.blood     the plugin's tools
    plugins/greet/plugin.json      optional: { "state": { "visits": 2 } } when its shape changed, or "joins", below

The package has the plugin's name. **Every `pub fn` in `server.blood` is a tool** (methods such as
`pub fn Hello.length` are not). Code for other plugins goes in another file of the package. Plugins use each other's
code as ordinary packages, with a `Dep`: that is a copy, not the running plugin, which `l.ask` reaches. Folders in
`lib/` are packages too. Only the packages a program depends on are built.

```blood
namespace greet

@derive(std.Json)
pub struct Hello {
    /// Who to greet.
    pub name: str
    pub loud: Option<bool>
}

/// Says hello.
pub fn hello(l: liquid.Link, call: liquid.Call, input: Hello) -> str needs { std.sys.Stdio, std.sys.Process, std.tasks.Tasks } fails { liquid.Failed } {
    let n = 1u64
    if l.read(call, "visits", input.name)? is .Some(kept) { n = (std.json.decode<u64>(kept.value) ?? 0u64) + 1u64 }
    l.write(call, "visits", input.name, "$n")?
    "Hello ${input.name}. This is visit $n."
}
```

(Two calls at the same moment can both read the same number. `write_if` below is how to count without losing any: when
it gives false, read again and retry. The `memory` plugin that `liquid init FOLDER --language blood` makes uses it.)

- A tool takes any of `l: liquid.Link` (what it can ask Liquid for), `call: liquid.Call` (`call.from` is who made the
  call) and one struct with `@derive(std.Json)`, in that order. `Option` fields and fields with a default need not be
  given. A field written `@std.Json(raw) pub extra: str` takes any JSON and holds it as text. `///` comments are the
  descriptions an agent reads.
- It returns `str`, nothing, any type with `@derive(std.Json)` (or a `Vec`, number or `bool`), or
  `liquid.Raw { json }` for JSON it already has as text.
- When it returns a struct, agents are told its fields, and the answer has to fit them. A line `/// @readonly` says that the tool
  changes nothing, so that an agent may use it without asking.
- `fails` names `liquid.Failed { message }`, or other structs of the plugin, or of a package it uses, that have a
  `message: str`. Write the message for the agent that reads it.
- `needs` lists what it uses. The program provides `std.sys.Host`, `std.tasks.PoolTasks` and every
  `pub shareable extern service` of its plugins; `std.os.Libc` is provided inside the function that uses it.
- Everything except `health` runs on several tasks, so it cannot use `std.sys.Env`, `Signals`, `Tty`, `Unix`, `Caps`
  or `HostTelemetry`: Blood keeps those to one task. Read an environment variable with `l.env("HOME")`. `Fs`, `Net`,
  `Dns`, `Clock`, `Random`, `Poll`, `Stdio`, `Process` and `Tasks` are fine.
- C code: put the files in the plugin's folder and name them in its `package.blood`; the build takes them from there.

      Package { name: "that", deps: [Dep { name: "liquid" }], ffi: Ffi { symbols: ["that_twice"], common: Link { c_sources: ["twice.c"] } } }

      pub shareable extern service C { fn twice(n: i32) -> i32 = "that_twice"; }      // in a .blood file of the plugin

  A function that calls it says `needs { C }`, or `needs { that.C }` in another plugin, which has
  `Dep { name: "that", allow_ffi: true }`.
- Up to 32 calls run at once, each in its own task.
- A trap (an index out of bounds, an overflow) stops the whole program. Liquid starts it again; the running calls are
  cut off.
- Five names are not tools: `health()` runs while a new version is checked, `start(l: liquid.Link)` sets it up (calls
  wait until it returns, within a minute, so work that goes on forever needs a main of its own; failing refuses the
  new version and the old one goes on; when only one can hold something, such as a port, put `{ "single": true }` in
  `plugin.json`), and `convert(input: liquid.Old) -> str` gives the JSON of a value in the new shape, or `"null"` to
  drop it. `Old` has `state`, `from` (the old version number), `key` and `value` (JSON text). In `start`, pass
  `liquid.Call.none()` where `l` asks for a call. The other two join in on tools of other plugins, which `plugin.json`
  names: `{ "joins": { "before": ["notes.save"] } }`.
  `before(l: liquid.Link, call: liquid.Call, input: liquid.Joined) -> str` gives the input to go on with as JSON, and
  failing refuses the call; `after`, written the same way, gives the value to go on with. `"null"`, or returning
  nothing, leaves things as they are. `l` and `call` may be left out. For `{ "joins": { "on": ["notes.saving"] } }`
  write `on` as a tool whose input has `hook: str` and `@std.Json(raw) value: str`. `Joined` has `tool`, and `input`
  and `value` as JSON text.

What `l` does. Values are JSON text, and each can fail with `liquid.Failed`:

    l.read(call, state, key) -> Option<liquid.Kept>          // Kept { key, value, rev }
    l.write(call, state, key, json)
    l.write_if(call, state, key, rev, json) -> bool          // false when it changed since it was read; rev 0: it must not exist
    l.remove(call, state, key)
    l.all(call, state) -> Vec<liquid.Kept>                   // in order of key
    l.after(call, state, key, limit), l.before(call, state, key, limit)      // the entries from a key on, or up to it; "" is the end
    l.search(call, state, text, limit) -> Vec<liquid.Kept>   // with any of the words, best match first
    l.ask(call, "other.tool", json) -> str                   // a tool of another plugin, in any language
    l.step(call, name) -> Option<str>                        // the result of a finished step, or .None: do it, then l.did(...)
    l.did(call, name, json)
    l.piece(call, json)                                      // a part of the answer, before the tool gives the whole
    l.stopped(call) -> bool                                  // nobody wants the answer any more: return
    l.tell(call, text)                                       // says something to everyone who is connected
    l.hook(call, "saving", json) -> str                      // lets other plugins join in at this point; gives the last value
    l.env(name) -> Option<str>                               // an environment variable, as it was at the start

When a newer version goes on with a call, its `step` fails, and from then on nothing the old version sends for that
call reaches Liquid, its answer included, even if the tool catches the failure. Let it return.

For several requests in progress at once: `let box = l.mailbox()`, `l.send(call, box, tag, name, json)` (can fail;
`tag` is a `u64` of your own, to know the answers by), `l.wait(box, ns) -> Option<liquid.Answer>`
(`Answer { tag, ok, text }`), `l.release(box)`. Use `step`, not `send`, for steps.

JSON goes through as text, however deeply nested, except into a typed input, where `std.json` stops at 128 levels.
Plugins in TypeScript read numbers as doubles, so whole numbers past 2^53 lose precision there; send those as strings.

## The build

Liquid writes `.liquid/` and a `workspace.blood` in its build folder and runs a release `blood build`. An app may have
its own `workspace.blood` (for `grants` or `toolchain`); it has to list `".liquid/kit"` and `".liquid/main"` among its
members.

## A plugin with its own main

A plugin may have an `entry` in its `package.blood`. Then its own `main` runs and `server.blood` is not needed. It
uses `liquid.Link` directly:

- `liquid.Link.open()` reads Liquid's first message. `l.data` is a folder it may write to.
- `l.ready(tools_json)` sends the tools, a JSON array of `{"name","description","input"}`, and `"output"` and `"readOnly"` if you like (to join in, add no tool:
  calls named `<plugin>.before` and `.after` come, and `call.joined()` reads them); `l.unready(why)` refuses the
  version.
- `l.listen()` on one task reads the input. It ends the program when Liquid says stop.
- `l.wait_go()` blocks until it may set itself up; do nothing before that. Calls come at once after it and wait in
  `next`, so set up first and take calls then.
- When setting up can go wrong, send the tools with `l.ready_starting(tools_json, joins_json)` in place of `ready`.
  After `wait_go`, say `l.started()` when it is done, or `l.unready(why)`: then this version is refused and the one
  before it goes on.
- Processes that the plugin started are stopped after the plugin ends, without a warning to them.
- `l.next() -> Option<liquid.Call>` (`Call { id, tool, from, input }`), then `l.reply(id, json)` or `l.fail(id, why)`.
  A `convert` comes here too, before `go`, as the tool `<plugin>.convert`; `call.old()` gives its `liquid.Old`.
- `main` ends with `l.close()`, or the compiler refuses it.

```blood
namespace held

fn serve(l: liquid.Link) needs { std.sys.Stdio, std.sys.Process, std.tasks.Tasks } {
    l.wait_go()
    while l.next() is .Some(call) { l.reply(call.id, call.input) }
}

pub fn main() {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let l = liquid.Link.open()
        l.ready(r#"[{"name":"held.echo","description":"Says it back.","input":{"type":"object","properties":{}}}]"#)
        scope {
            let worker = fork { serve(l) }
            l.listen()
            std.tasks.Task.join_ok(move worker)
        }
        l.close()
    }
}
```
