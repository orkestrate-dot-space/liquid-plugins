# storage: keep saved data in a place you choose

With this plugin, everything that plugins save with `state()` is stored by it instead of by Liquid. As it comes, it
writes one JSON file for each state, which people can read. Change it to keep data elsewhere, such as in your own
database, or to encrypt it. The other plugins don't notice the difference.

Its `plugin.json` has `{ "replaces": "storage" }`. It has three tools, which agents don't see:

| Tool | What it does |
|---|---|
| `read({ state, key })` | Returns `{ value, rev }`, or null. `rev` is at least 1 and grows with every write to that key, until it is removed |
| `list({ state })` | Returns every entry, as `{ key, value, rev }`. It also receives `from`, `to`, `limit` and `last`, and may leave those to Liquid |
| `write({ state, key, value })` | Stores the value. With `remove: true` instead of `value`, it removes the key. The data must be safe by the time it returns |

An optional fourth, `search({ state, text, limit })`, returns the entries that contain any of the words, best match
first. Without it, Liquid searches the result of `list`.

**When you load it,** reads and writes wait while all data moves to the new plugin. Liquid reads it all back and
compares it before switching over. If anything is missing or different, or the load fails for another reason,
everything stays where it was. The same happens when you change this plugin, replace it with another, or remove it.

Each load also asks this plugin to keep a copy of everything saved, for `--restore-state`: in the states `.snapshots/1`,
`.snapshots/2` and so on, one for each version, for the newest 50.

After the move, Liquid deletes its own copy, and none of it can be read from `liquid.db`. So if this plugin loses
data, it is gone.

**Liquid still keeps** the list of versions, the finished steps of long work, and copies of data from before a change
of format. Those copies are readable even if this plugin encrypts.

The plugin can't use `state()` itself, and must not call a plugin that does. Writes happen one at a time. While this
plugin isn't running, nothing can be saved, so keep it small and change it with care.
