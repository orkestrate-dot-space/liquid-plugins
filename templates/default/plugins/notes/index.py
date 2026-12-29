import json
import sys

_next_id = 1
_pending = []


def _send(msg):
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", **msg}) + "\n")
    sys.stdout.flush()


def _rpc_call(method, params):
    global _next_id
    req_id = _next_id
    _next_id += 1
    _send({"id": req_id, "method": method, "params": params})
    while True:
        line = sys.stdin.readline()
        if not line:
            raise RuntimeError("host closed stdin")
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        if msg.get("id") == req_id and "method" not in msg:
            if "error" in msg:
                raise RuntimeError(msg["error"].get("message", str(msg["error"])))
            return msg.get("result", {}).get("value")
        _pending.append(msg)


TOOLS = [
    {
        "name": "notes.save",
        "description": "Save a note under a key.",
        "input": {
            "type": "object",
            "properties": {
                "key": {"type": "string", "description": "Note key."},
                "text": {"type": "string", "description": "Note text."},
            },
            "required": ["key", "text"],
        },
    },
    {
        "name": "notes.get",
        "description": "Get a saved note by key.",
        "readOnly": True,
        "input": {
            "type": "object",
            "properties": {
                "key": {"type": "string", "description": "Note key."},
            },
            "required": ["key"],
        },
    },
    {
        "name": "notes.list",
        "description": "List all saved notes.",
        "readOnly": True,
        "input": {"type": "object", "properties": {}},
    },
]


def _handle(msg):
    method = msg.get("method")
    msg_id = msg.get("id")
    params = msg.get("params") or {}

    if method == "initialize":
        _send({"id": msg_id, "result": {"protocolVersion": 2, "capabilities": {"tools": TOOLS}}})
    elif method == "lifecycle/activate":
        _send({"id": msg_id, "result": {}})
    elif method == "shutdown":
        _send({"id": msg_id, "result": {}})
        return False
    elif method == "tools/call":
        name = params.get("name", "")
        args = params.get("arguments") or {}
        try:
            if name in ("notes.save", "save"):
                key = str(args.get("key", ""))
                text = str(args.get("text", ""))
                _rpc_call("state/write", {"state": "notes", "key": key, "value": text})
                _send({"id": msg_id, "result": {"value": f"Saved {key}."}})
            elif name in ("notes.get", "get"):
                key = str(args.get("key", ""))
                entry = _rpc_call("state/read", {"state": "notes", "key": key})
                val = entry.get("value") if isinstance(entry, dict) else None
                _send({"id": msg_id, "result": {"value": val}})
            elif name in ("notes.list", "list"):
                entries = _rpc_call("state/list", {"state": "notes"}) or []
                items = [{"key": e["key"], "value": e["value"]} for e in entries]
                _send({"id": msg_id, "result": {"value": items}})
            else:
                _send({"id": msg_id, "error": {"code": -32601, "message": f"unknown tool: {name}"}})
        except Exception as exc:
            _send({"id": msg_id, "error": {"code": -32603, "message": str(exc)}})
    elif msg_id is not None:
        _send({"id": msg_id, "error": {"code": -32601, "message": f"unknown method: {method}"}})
    return True


def main():
    while True:
        if _pending:
            msg = _pending.pop(0)
        else:
            line = sys.stdin.readline()
            if not line:
                break
            line = line.strip()
            if not line:
                continue
            msg = json.loads(line)
        if not _handle(msg):
            break


if __name__ == "__main__":
    main()
