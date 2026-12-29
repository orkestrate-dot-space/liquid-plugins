# What a plugin can ask Liquid for (JSON-RPC 2.0, protocolVersion 2). How to use it: `liquid docs python`.
import threading

from .run import RpcError, Stopped, _meta_for, answer_of, app_dir, ask, folder, notify, now, offer, piece, request


class state:
    """What the plugin remembers, under a name of its own. It outlives the code, and a call that wrote it is safe."""

    def __init__(self, name):
        self.name = name

    def _ask(self, method, **q):
        params = {"state": self.name, **{k: v for k, v in q.items() if v is not None}}
        return request(method, params).get("value")

    def get(self, key, default=None):
        r = self._ask("state/read", key=key)
        return r["value"] if r else default

    def set(self, key, value):
        self._ask("state/write", key=key, value=value)

    def remove(self, key):
        self._ask("state/write", key=key, remove=True)

    def update(self, key, change):
        """Changes a value. `change` gets what is there now, or None, and may run again if someone else changed it at the same time."""
        while True:
            r = self._ask("state/read", key=key)
            value = change(r["value"] if r else None)
            if self._ask("state/write", key=key, value=value, rev=r["rev"] if r else 0):
                return value

    def all(self, start=None, end=None, limit=None, last=None):
        """Its entries as (key, value), in order of key: all, or those from one key to another, and at most `limit`, counted from the end with `last`."""
        return [(e["key"], e["value"]) for e in self._ask("state/list", **{"from": start, "to": end}, limit=limit, last=last)]

    def search(self, text, limit=None):
        """The entries with any of these words in the value or the key, best match first, 20 unless you say. "Quoted words" stay together."""
        return [(e["key"], e["value"]) for e in self._ask("state/search", text=text, limit=limit)]


def read_only(tool):
    """`@read_only` above a tool says that it changes nothing, so that an agent may use it without asking."""
    return tool


def call(tool, input=None, agent=None):
    """Calls a tool of another plugin, whatever its language: the one that runs, with what it holds in memory."""
    return ask(tool, input or {}, agent=agent)


def pieces(tool, input=None, agent=None):
    """The same for a tool whose answer comes in pieces: `for part in pieces("model.say", {..})`. Leaving the loop stops the call."""
    return answer_of(tool, input or {}, agent)


def stopped():
    """An Event that is set when nobody wants the answer to the call that is running any more."""
    c = now.get()
    return c.stop if c else threading.Event()


def caller():
    """Who made the call that is running: one agent's connection, or "cli"."""
    c = now.get()
    return c.agent if c else "app"


def tell(text):
    """Says something to everyone who is connected, without being asked."""
    notify("notifications/message", {"text": text})


def hook(name, value):
    """A moment where other plugins can join in: each gets the value in turn and may pass on another one. Gives the last."""
    meta = _meta_for()
    params = {"name": name, "value": value}
    if meta:
        params["_meta"] = meta
    return request("hooks/emit", params).get("value")


def emit(name, value):
    """Broadcasts an event to subscribers without waiting for their results."""
    notify("events/emit", {"name": name, "value": value})


def register_contribution(id, kind, spec, scope=None, target=None):
    params = {"id": id, "kind": kind, "spec": spec}
    if scope is not None:
        params["scope"] = scope
    if target is not None:
        params["target"] = target
    request("contributions/register", params)


def dispose_contribution(id=None, scope=None, kind=None):
    params = {}
    if id is not None:
        params["id"] = id
    if scope is not None:
        params["scope"] = scope
    if kind is not None:
        params["kind"] = kind
    notify("contributions/dispose", params)


def list_contributions(kind=None, target=None):
    params = {}
    if kind is not None:
        params["kind"] = kind
    if target is not None:
        params["target"] = target
    return request("contributions/list", params).get("items", [])


def list_tools():
    return request("tools/list", {}).get("tools", [])


def inspect():
    return request("host/inspect", {})


def step(name, work):
    """One step of long work: `work` is a function without arguments. Its result is kept, so after a change or a crash the work goes on
    with the next step. A step that was cut off runs again, so give anything outside the app the same key each time."""
    from .run import Moved, finished
    meta = _meta_for()
    params = {"name": name}
    if meta:
        params["_meta"] = meta
    r = request("job/step", params).get("value") or {}
    if r.get("done"):
        return r["value"]
    if r.get("moved"):
        raise Moved()
    value = finished(work())
    done_params = {"name": name, "value": value}
    if meta:
        done_params["_meta"] = meta
    request("job/complete", done_params)
    return value
