# Keeps things word for word and never rewrites them. The agent that asks decides what matters, when it needs it.
import uuid
from datetime import datetime, timezone

from liquid import caller, read_only, state

log = state("log")


def remember(text: str):
    """Keeps something for later, word for word: what happened, what was decided and why, what somebody said."""
    # Keys begin with the time, so the log stays in order.
    key = f"{datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3]}-{uuid.uuid4().hex[:8]}"
    log.set(key, {"text": text, "from": caller()})
    return f"Kept as {key}."


@read_only
def search(text: str, limit: int = 10):
    """Finds what was kept, best match first. Any of the words will do, so give several; "quoted words" stay together."""
    return _show(log.search(text, limit))


@read_only
def around(key: str, count: int = 5):
    """What was kept just before and after an entry that search found."""
    before = [e for e in log.all(end=key, limit=count + 1, last=True) if e[0] != key]
    return _show(before + log.all(start=key, limit=count + 1))


@read_only
def recent(limit: int = 10):
    """The last things that were kept, oldest first."""
    return _show(log.all(limit=limit, last=True))


# A name that begins with _ is no tool.
def _show(found):
    return "\n".join(f"[{key}] {e['from']}: {e['text']}" for key, e in found) or "Nothing found."
