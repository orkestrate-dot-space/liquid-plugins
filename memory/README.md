# memory: remember what matters

It keeps what agents tell it, word for word, and never rewrites or summarizes it. An agent that needs something
searches for it.

| Tool | Input | What it returns |
|---|---|---|
| `memory.remember` | `text` | `Kept as KEY.` The key begins with the time |
| `memory.search` | `text`, `limit` | Entries that contain any of the words, best match first |
| `memory.around` | `key`, `count` | That entry, with what was stored just before and after it |
| `memory.recent` | `limit` | The latest entries, oldest first |

It is a starting point, and yours to change. If you keep searching for the same kind of thing, make a tool for it. The
entries are in the state `log`.

All agents that use the app share one memory, and each entry says who stored it. It doesn't record anything by itself.
