# history: keep every version in a place you choose

With this plugin, every version of the app's source is stored by it, and `undo`, `back` and `show` read old versions
from it. As it comes, it stores each version in a folder. Change it to store them elsewhere, such as in a repository
that you push to a server.

Its `plugin.json` has `{ "replaces": "history" }`. It has three tools, which agents don't see:

| Tool | What it does |
|---|---|
| `list()` | Returns the versions it has, as `[{ n, .. }]` |
| `save({ n, who, why, at, folder })` | Stores the files in `folder` as version `n`. The folder is deleted after it returns |
| `read({ n, folder })` | Puts the files of version `n` into `folder`, which is empty |

**When you load it,** the plugin receives every earlier version. Liquid reads each one back and compares it, and
refuses the plugin if any differ. From then on it receives each new version as it is made. If it fails to store one,
Liquid offers that version again at the next load.

**Liquid still keeps a copy of its own,** in Git. It needs one to merge two people's changes, and to start the app
when this plugin doesn't work. So this plugin decides where versions are stored and read, but it can't be the only
copy.
