import json
import os
import subprocess
import sys

liquid = os.environ.get("LIQUID", "liquid")


def run_tool(*args):
    res = subprocess.run([liquid, *args], capture_output=True, text=True)
    if res.returncode != 0:
        raise AssertionError(f"{args} failed ({res.returncode}): {res.stderr or res.stdout}")
    return res.stdout.strip()


def main():
    run_tool("start")
    saved = run_tool("call", "notes.save", "--key", "hello", "--text", "world")
    assert "hello" in saved, f"unexpected save output: {saved!r}"

    got = run_tool("call", "notes.get", "--key", "hello")
    assert got == "world", f"expected 'world', got {got!r}"

    listed = json.loads(run_tool("call", "notes.list"))
    assert any(item.get("key") == "hello" and item.get("value") == "world" for item in listed), (
        f"expected hello=world in {listed!r}"
    )
    print("smoke ok")


if __name__ == "__main__":
    main()
