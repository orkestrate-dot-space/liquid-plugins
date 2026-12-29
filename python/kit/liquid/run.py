# The program Liquid starts: the plugin's functions behind the JSON-RPC 2.0 messages (protocolVersion 2) in docs/languages.md. Each call has a thread of its own.
import asyncio
import contextvars
import importlib
import inspect
import itertools
import json
import os
import queue
import sys
import threading
import traceback

PROTOCOL_VERSION = 2

out = sys.stdout
sys.stdout = sys.stderr      # a print in a plugin must not mix with the messages
one = threading.Lock()
offering = threading.Lock()


class RpcError(RuntimeError):
    def __init__(self, code, message, data=None):
        super().__init__(message)
        self.code = code
        self.data = data


class Stopped(Exception):
    """Nobody wants the answer any more."""


class Moved(BaseException):
    """A newer version goes on with this call, so there is no answer from here."""


class Call:
    def __init__(self, id, agent, progress_token=None):
        self.id, self.agent, self.progress_token, self.stop = id, agent, progress_token, threading.Event()


now = contextvars.ContextVar("call", default=None)
calls, waiting, live = {}, {}, {}
numbers = itertools.count(1)
ready_for_calls = threading.Event()
me, runs, files, app_folder, plugin = "", False, "", "", None


def plain(v):
    """What JSON has no word for."""
    if isinstance(v, (set, frozenset)):
        return list(v)
    if hasattr(v, "isoformat"):
        return v.isoformat()
    if type(v).__name__ in ("Decimal", "UUID", "PosixPath", "WindowsPath"):
        return str(v)
    raise TypeError(f"{type(v).__name__} is nothing that JSON can hold")


def send(m):
    line = json.dumps({"jsonrpc": "2.0", **m}, default=plain, allow_nan=False) + "\n"
    with one:
        out.write(line)
        out.flush()


def reply(id, result):
    send({"id": id, "result": result})


def reply_error(id, code, message, data=None):
    err = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    send({"id": id, "error": err})


def notify(method, params=None):
    send({"method": method, "params": params or {}})


def _meta_for(agent=None, progress_token=None):
    c = now.get()
    meta = {}
    if c:
        meta["parentId"] = c.id
    if agent:
        meta["from"] = agent
    if progress_token is not None:
        meta["progressToken"] = progress_token
    return meta


def begin_rpc(method, params, parts=False):
    if not runs:
        raise RuntimeError(f"{method} was used before it runs. While a new version is checked, the old one is still at work; do this in a tool, or in start()")
    id, q = f"p{next(numbers)}", queue.Queue()
    waiting[id] = q
    final_params = dict(params or {})
    if parts:
        meta = dict(final_params.get("_meta") or {})
        meta["progressToken"] = id
        final_params["_meta"] = meta
    try:
        send({"id": id, "method": method, "params": final_params})
    except BaseException:
        waiting.pop(id, None)
        raise
    return id, q


def result_of(id, m):
    waiting.pop(id, None)
    if "error" in m and m["error"] is not None:
        err = m["error"]
        code = err.get("code", -32603) if isinstance(err, dict) else -32603
        msg = err.get("message", str(err)) if isinstance(err, dict) else str(err)
        data = err.get("data") if isinstance(err, dict) else None
        if code == -32001 or str(msg).endswith("it was stopped"):
            raise Stopped(msg)
        if code == -32002:
            raise Moved(msg)
        raise RpcError(code, msg, data)
    return m.get("result") or {}


def request(method, params=None):
    id, q = begin_rpc(method, params)
    return result_of(id, q.get())


def ask(tool, input, agent=None):
    meta = _meta_for(agent=agent)
    params = {"name": tool, "arguments": input or {}}
    if meta:
        params["_meta"] = meta
    res = request("tools/call", params)
    return res.get("value")


def answer_of(tool, input, agent):
    meta = _meta_for(agent=agent)
    params = {"name": tool, "arguments": input or {}}
    if meta:
        params["_meta"] = meta
    id, q = begin_rpc("tools/call", params, parts=True)
    over = False
    try:
        while True:
            m = q.get()
            if m.get("method") == "notifications/progress":
                yield (m.get("params") or {}).get("value")
            else:
                over = True
                return result_of(id, m).get("value")
    finally:
        if not over:
            waiting.pop(id, None)
            notify("notifications/cancelled", {"requestId": id})


def folder():
    """A folder of the plugin's own, for files. It stays through changes and restarts, and is copied when the app is."""
    if not files:
        raise RuntimeError("folder() is known from health() and start() on, not at the top of the file")
    return files


def app_dir():
    """The app's source folder (for resolving files outside plugins/, such as examples/ or scripts/)."""
    if not app_folder:
        raise RuntimeError("app_dir() is known from health() and start() on (requires Liquid passing appDir in initialize)")
    return app_folder


def piece(value):
    """A part of the answer to the call that is running, before the rest is there."""
    c = now.get()
    if c and not c.stop.is_set():
        token = c.progress_token if c.progress_token is not None else c.id
        notify("notifications/progress", {"progressToken": token, "value": value})


def offer(name, about, run):
    """A tool that is there only while the plugin runs. `about` has `description` and `input`, a JSON Schema, and may have
    `output`, the same of what it gives, and `readOnly`; `run` gets the input by name.
    Gives a function that takes it away."""
    full = f"{me}.{name}"
    tool = {**about, "name": full}
    with offering:
        live[full] = (tool, run)
    if runs:
        try:
            request("contributions/register", {"id": full, "kind": "tool", "spec": tool})
        except Exception:
            pass

    def away():
        with offering:
            if live.get(full, (0, 0))[1] is run:
                del live[full]
                notify("contributions/dispose", {"id": full})
    return away


def finished(v):
    """What a function gave, when it is async too. From a generator, each value it yields is a piece; the answer is what it returns, or else all
    pieces together."""
    if inspect.isawaitable(v):
        async def wait():
            return await v
        return asyncio.run(wait())
    if inspect.isasyncgen(v):
        async def each():
            parts = []
            try:
                async for p in v:
                    go_on()
                    parts.append(p)
                    piece(p)
            finally:
                await v.aclose()
            return parts
        return together(asyncio.run(each()))
    if inspect.isgenerator(v):
        parts = []
        while True:
            try:
                p = next(v)
            except StopIteration as e:
                return e.value if e.value is not None else together(parts)
            try:
                go_on()
            except Stopped:
                v.close()
                raise
            parts.append(p)
            piece(p)
    return v


def go_on():
    c = now.get()
    if c and c.stop.is_set():
        raise Stopped("it was stopped")


def together(parts):
    return "".join(parts) if all(isinstance(p, str) for p in parts) else parts


def work_tool(c, params, tools):
    now.set(c)
    full_name = params.get("name", "")
    name = full_name.split(".", 1)[1] if "." in full_name else full_name
    input = params.get("arguments") or {}
    try:
        ready_for_calls.wait()      # the plugin sets itself up first
        go_on()
        if full_name in live:
            f = live[full_name][1]
        elif hasattr(plugin, name):
            f = getattr(plugin, name)
        else:
            reply_error(c.id, -32601, f"there is no tool {full_name}")
            return
        value = finished(f(**input))
        reply(c.id, {"value": value})
    except Moved:
        pass
    except Stopped as e:
        reply_error(c.id, -32001, str(e) or "it was stopped")
    except RpcError as e:
        reply_error(c.id, e.code, str(e), e.data)
    except BaseException as e:
        traceback.print_exc()
        reply_error(c.id, -32603, str(e) or type(e).__name__)
    finally:
        calls.pop(c.id, None)


def work_migrate(id, params):
    try:
        f = getattr(plugin, "convert", None)
        if not callable(f):
            reply_error(id, -32601, f"the plugin {me} has no function convert()")
            return
        value = finished(f(state=params["state"], version=params["fromVersion"], key=params["key"], value=params["value"]))
        if value is None:
            reply(id, {"drop": True})
        else:
            reply(id, {"value": value})
    except BaseException as e:
        traceback.print_exc()
        reply_error(id, -32603, str(e) or type(e).__name__)


def set_up(id, params):
    try:
        f = getattr(plugin, "start", None)
        if callable(f):
            replaces = bool(params.get("replaces", False))
            finished(f(**({"replaces": replaces} if "replaces" in inspect.signature(f).parameters else {})))
        ready_for_calls.set()
        reply(id, {})
    except BaseException as e:
        traceback.print_exc()
        reply_error(id, -32603, f"{me}.start failed: {e or type(e).__name__}")


def serve(name, tools, uses, module=None, folder=None):
    global me, runs, files, app_folder, plugin
    me = name
    plugin_dir = folder or os.path.join("plugins", name)
    sys.path.insert(1, os.path.join(sys.path[0], plugin_dir))      # for the files beside index.py / server.py
    plugin = importlib.import_module(module or f"plugins.{name}.server")
    names = {t["name"] for t in tools}
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            m = json.loads(line)
        except Exception:
            continue
        if not isinstance(m, dict):
            continue

        # Response to a plugin -> host request.
        if isinstance(m.get("id"), str) and ("result" in m or "error" in m):
            q = waiting.get(m["id"])      # it may be gone just now
            if q:
                q.put(m)
            continue

        method = m.get("method")
        params = m.get("params") or {}

        if method == "initialize":
            pv = params.get("protocolVersion")
            if isinstance(pv, int) and pv > PROTOCOL_VERSION:
                reply_error(m["id"], -32004, f"unsupported protocolVersion {pv}; this kit speaks {PROTOCOL_VERSION}")
                continue
            if params.get("plugin"):
                me = params["plugin"]
            files = params.get("dataDir", "")
            app_folder = params.get("appDir", "")
            try:
                if hasattr(plugin, "health"):
                    finished(plugin.health())
                reply(m["id"], {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {
                        "tools": tools,
                        "uses": uses,
                        "joins": [w for w in ("before", "after") if hasattr(plugin, w)],
                    },
                })
            except Exception as e:
                reply_error(m["id"], -32603, f"the check failed: {e or type(e).__name__}")
        elif method == "lifecycle/activate":
            runs = True
            threading.Thread(target=set_up, args=(m["id"], params), daemon=True).start()
        elif method == "shutdown":
            reply(m["id"], {})
            break
        elif method == "state/migrate":
            threading.Thread(target=work_migrate, args=(m["id"], params), daemon=True).start()
        elif method == "tools/call":
            meta = params.get("_meta") or {}
            c = calls[m["id"]] = Call(m["id"], meta.get("from", ""), meta.get("progressToken"))
            threading.Thread(target=work_tool, args=(c, params, names), daemon=True).start()
        elif method == "notifications/cancelled":
            c = calls.get(params.get("requestId"))
            if c:
                c.stop.set()
        elif method == "notifications/progress":
            q = waiting.get(str(params.get("progressToken")))
            if q:
                q.put(m)
        elif "id" in m:
            reply_error(m["id"], -32601, f"unknown method: {method}")
    sys.stderr.flush()
    os._exit(0)
