# Writing plugins in Python

It needs `python3` (tested with 3.11 and 3.13). The functions in a plugin's `index.py` or `server.py` are its tools, except those
whose names begin with `_`. Put code that several plugins use in `lib/` (`from lib.dates import week`). Each plugin
gets a copy of it.

```python
from liquid import state

notes = state("notes")      # the name is all it needs

def add(title: str, text: str = ""):
    """Keeps a note.

    Args:
        title: What to call it.
        text: Markdown.
    """
    notes.set(title, text)
    return f"Kept {title}."
```

- The docstring is what an agent reads, and the type hints are what a call is checked against: `str`, `int`, `float`,
  `bool`, `list[str]`, `dict[str, int]`, `int | None`, `Literal["a", "b"]` and a `TypedDict` in the same file. For
  Python before 3.10, begin the file with `from __future__ import annotations`. A parameter with a default may be left
  out.
- A return type such as `-> Note`, with a `TypedDict`, tells agents what they get, and an answer has to fit it. `@read_only`
  (`from liquid import read_only`) says that a tool changes nothing, so that an agent may use it without asking.
- A tool returns text or anything JSON can hold. What an error says is what the agent gets, so say what to do:
  `raise ValueError("amount must be more than 0")`.
- `state(name)` has `get(key)`, `set(key, value)`, `remove(key)`, `update(key, lambda now: (now or 0) + 1)`,
  `all(start, end, limit, last)` and `search("some words", limit)`. The last two give a list of `(key, value)`. Use
  `update` when the new value depends on the old one: calls run at the same time, each in a thread.
- `call("other.tool", {"text": "hi"})` calls another plugin, in any language. `step(name, work)` is one step of long
  work. `caller()` says who called. `folder()` is a folder of the plugin's own, for files. `app_dir()` is the app's
  source root, for resolving files outside `plugins/`.
- A tool gives its answer in pieces when it uses `yield`. `for part in pieces("model.say", {"text": "hi"})` reads them
  from another plugin, and leaving the loop stops that call.
- `stopped()` is a `threading.Event` that is set when nobody waits any more. Check it during long work.
- `tell(text)` says something to everyone who is connected. `value = hook("saving", value)` lets other plugins join in
  at that point.
- `offer("name", {"description": "..", "input": {..}}, run)` adds a tool while the plugin runs, with `input` as JSON
  Schema (and `output` and `readOnly` if you like), and gives a function that takes it away.
- A tool can also be `async def`. Each call has an event loop of its own, so what stays open between calls belongs in
  a thread.
- To give an agent a picture, return `{"type": "image", "file": "/path/shot.png"}`.
- Settings and keys: `os.environ["NAME"]`, from the `.env` files that `liquid docs` tells of. `print` goes to the log.
- Five functions are not tools. `health()` runs while a new version is checked, and an error refuses it.
  `start(replaces)` sets the plugin up: put servers, timers and connections there, not at the top of the file. If it
  raises, the new version is refused and the old one carries on. If only one program can hold what it opens, such as a
  port, put `{ "single": true }` in `plugin.json`. `convert(state, version, key, value)` gives a value in the state's
  new shape, or None to drop it; `plugin.json` then says `{ "state": { "notes": 2 } }`.
- The other two join in on tools of other plugins, which `plugin.json` names:
  `{ "joins": { "before": ["notes.save"], "after": ["notes.save"] } }`. `before(tool, input)` returns the input to go
  on with, and an error refuses the call. `after(tool, input, value)` returns the value to go on with. Returning None
  leaves things as they are. `on(hook, value)` is for moments: `{ "joins": { "on": ["notes.saving"] } }`.
- Packages go in `requirements.txt`: in the app's folder for all plugins, or in a plugin's own folder, so that they go
  with it when it is given away. Liquid gets them with pip when it builds the plugin, and leaves the Python on the
  computer as it is.
