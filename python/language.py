# Python builder: the functions of a plugin's index.py or server.py whose names do not begin with _ are its tools.
# Speaks JSON-RPC 2.0 (protocolVersion 2) and exposes the internal `python.prepare` tool.
import sys

sys.dont_write_bytecode = True

import json
import shutil
from pathlib import Path

from read import Wrong, calls_of, tools_of

MAIN = """import os, sys
sys.path[:0] = [os.path.dirname(os.path.dirname(os.path.abspath(__file__)))]
# Before the packages of the computer, and after what comes with Python.
at = next((i for i, p in enumerate(sys.path) if p.endswith("-packages")), len(sys.path))
sys.path.insert(at, os.path.join(sys.path[0], ".liquid", "packages"))
from liquid.run import serve
serve({!r}, {!r}, {!r}, module={!r}, folder={!r})
"""


def entry_of(root, folder):
    for name in ("index.py", "server.py"):
        rel = f"{folder}/{name}"
        if (root / rel).is_file():
            return rel, name[:-3]
    raise Wrong(f"{folder}/index.py (or server.py) is missing: a plugin's tools are the functions in it")


def prepare(root, program, plugin_path=None):
    folder = plugin_path or f"plugins/{program}"
    file, stem = entry_of(root, folder)
    module = folder.replace("/", ".") + "." + stem
    # `on` is a tool like any other, unless the plugin says that it joins in on something with it.
    about = root / folder / "plugin.json"
    joins = json.loads(about.read_text(encoding="utf-8")).get("joins", {}) if about.is_file() else {}
    text = (root / file).read_text(encoding="utf-8")
    main = MAIN.format(program, tools_of(text, file, program, "on" in joins), calls_of(text, file), module, folder)

    shutil.rmtree(root / "liquid", ignore_errors=True)
    shutil.copytree("kit/liquid", root / "liquid")
    (root / ".liquid").mkdir(exist_ok=True)
    (root / ".liquid" / f"{program}.py").write_text(main, encoding="utf-8")
    # Packages: for all plugins, or a plugin's own, which go with it when it is given away.
    lists = ["requirements.txt", f"{folder}/requirements.txt"]
    wanted = [f"-r{f}" for f in lists if (root / f).is_file()]
    shutil.rmtree(root / ".liquid" / "packages", ignore_errors=True)
    build = ["python3", "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--target", ".liquid/packages", *wanted]
    return {
        **({"build": build} if wanted else {}),
        "run": ["python3", "-u", f".liquid/{program}.py"],
        "keep": ["plugins", ".liquid", "liquid", *(["lib"] if (root / "lib").exists() else [])],
        # Also those that are not there, so that adding one is noticed.
        "uses": [folder, "lib", *lists],
        "env": {"PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1"},
    }


CAPABILITIES = {
    "protocolVersion": 2,
    "capabilities": {
        "tools": [{
            "name": "python.prepare",
            "description": "Prepare a Python plugin to run",
            "internal": True,
            "input": {
                "type": "object",
                "properties": {
                    "dir": {"type": "string"},
                    "program": {"type": "string"},
                    "pluginPath": {"type": "string"},
                    "plugins": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["dir", "program"],
            },
        }],
    },
}


def send(m):
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", **m}) + "\n")
    sys.stdout.flush()


for line in sys.stdin.buffer:
    text = line.decode("utf-8", errors="replace").strip()
    if not text:
        continue
    try:
        m = json.loads(text)
    except Exception:
        continue
    method = m.get("method")
    params = m.get("params") or {}
    if method == "initialize":
        send({"id": m["id"], "result": CAPABILITIES})
    elif method == "lifecycle/activate":
        send({"id": m["id"], "result": {}})
    elif method == "shutdown":
        send({"id": m["id"], "result": {}})
        break
    elif method == "tools/call":
        name = params.get("name", "")
        if name in ("python.prepare", "prepare"):
            try:
                args = params.get("arguments") or {}
                res = prepare(Path(args["dir"]), args["program"], args.get("pluginPath"))
                send({"id": m["id"], "result": {"value": res}})
            except Wrong as e:
                send({"id": m["id"], "error": {"code": -32603, "message": str(e)}})
            except Exception as e:
                send({"id": m["id"], "error": {"code": -32603, "message": str(e)}})
        else:
            send({"id": m["id"], "error": {"code": -32601, "message": f"unknown tool: {name}"}})
    elif "id" in m:
        send({"id": m["id"], "error": {"code": -32601, "message": f"unknown method: {method}"}})
