# Reads a plugin's tools from its server.py, without running it: names, docstrings and type hints.
import ast
import re

# Functions that Liquid calls itself.
OWN = ("health", "start", "convert", "before", "after")

SIMPLE = {"str": "string", "int": "integer", "float": "number", "bool": "boolean", "None": "null"}
LISTS = {"list", "List", "Sequence", "Iterable"}
DICTS = {"dict", "Dict", "Mapping"}


class Wrong(Exception):
    """Something in server.py that whoever wrote it has to change."""


def parsed(text, file):
    try:
        return ast.parse(text, filename=file)
    except SyntaxError as e:
        raise Wrong(f"{file}:{e.lineno}: {e.msg}") from None


def tools_of(text, file, plugin, joins_on):
    tree = parsed(text, file)
    named = {}
    for n in tree.body:
        if isinstance(n, ast.ClassDef):
            named[n.name] = n
        elif isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name):
            named[n.targets[0].id] = n.value
    tools = []
    for n in tree.body:
        if not isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) or n.name.startswith("_") or n.name in OWN or (n.name == "on" and joins_on):
            continue
        a = n.args
        if a.posonlyargs or a.vararg:
            raise Wrong(f"{file}:{n.lineno}: {n.name}() gets its input by name, so it cannot have *args or parameters before a /. If it is not a tool, begin its name with _")
        words, about = split(ast.get_docstring(n) or "")
        given = [None] * (len(a.args) - len(a.defaults)) + a.defaults + a.kw_defaults
        properties, required = {}, []
        for arg, default in zip(a.args + a.kwonlyargs, given):
            properties[arg.arg] = {**schema(arg.annotation, named), **({"description": about[arg.arg]} if arg.arg in about else {})}
            if default is None:
                required.append(arg.arg)
        gives = schema(n.returns, named) if n.returns else {}
        reads = any(getattr(d, "id", getattr(d, "attr", "")) == "read_only" for d in n.decorator_list)
        tools.append({"name": f"{plugin}.{n.name}", "description": words, **({"output": gives} if gives else {}), **({"readOnly": True} if reads else {}), "input": {"type": "object", "properties": properties, "required": required, **({} if a.kwarg else {"additionalProperties": False})}})
    return tools


def schema(t, named, inside=()):
    """A type hint as JSON Schema. What it cannot say it leaves out, so that it never refuses what the tool takes."""
    again = lambda x: schema(x, named, inside)
    if isinstance(t, ast.Constant):
        if t.value is None:
            return {"type": "null"}
        # A hint in quotes.
        try:
            return again(ast.parse(t.value, mode="eval").body) if isinstance(t.value, str) else {}
        except SyntaxError:
            return {}
    if isinstance(t, ast.BinOp) and isinstance(t.op, ast.BitOr):
        return either([again(t.left), again(t.right)])
    name = t.id if isinstance(t, ast.Name) else t.attr if isinstance(t, ast.Attribute) else ""
    if name in SIMPLE:
        return {"type": SIMPLE[name]}
    if name in LISTS:
        return {"type": "array"}
    if name in DICTS:
        return {"type": "object"}
    if name in named and name not in inside:
        n = named[name]
        if not isinstance(n, ast.ClassDef):
            return schema(n, named, (*inside, name))
        return typed_dict(n, named, (*inside, name)) if any(getattr(b, "id", getattr(b, "attr", "")) == "TypedDict" for b in n.bases) else {}
    if isinstance(t, ast.Subscript):
        of = getattr(t.value, "id", getattr(t.value, "attr", ""))
        inner = getattr(t.slice, "value", t.slice) if type(t.slice).__name__ == "Index" else t.slice      # Python 3.8
        parts = inner.elts if isinstance(inner, ast.Tuple) else [inner]
        if of in LISTS:
            return {"type": "array", "items": again(parts[0])}
        if of in DICTS:
            return {"type": "object", "additionalProperties": again(parts[-1])}
        if of == "Optional":
            return either([again(parts[0]), {"type": "null"}])
        if of == "Union":
            return either([again(p) for p in parts])
        if of in ("Annotated", "Required", "NotRequired"):
            return again(parts[0])
        if of == "Literal" and all(isinstance(p, ast.Constant) for p in parts):
            return {"enum": [p.value for p in parts]}
    return {}


def either(parts):
    return {"anyOf": parts} if all(parts) else {}


def typed_dict(n, named, inside):
    fields = [f for f in n.body if isinstance(f, ast.AnnAssign)]
    part = any(k.arg == "total" and getattr(k.value, "value", True) is False for k in n.keywords) or any(getattr(b, "id", "") in named for b in n.bases)
    # Anywhere in the hint, also in quotes: then it is not refused when it is left out.
    may = lambda f: part or any("NotRequired" in str(getattr(x, "id", getattr(x, "attr", getattr(x, "value", "")))) for x in ast.walk(f.annotation))
    return {"type": "object", "properties": {f.target.id: schema(f.annotation, named, inside) for f in fields}, "required": [f.target.id for f in fields if not may(f)]}


def split(doc):
    """A docstring's words for the tool, and those for each parameter: from a part `Args:`, or from lines `:param name:`."""
    words, about, now, args = [], {}, None, None
    for line in doc.splitlines():
        s, deep = line.strip(), len(line) - len(line.lstrip())
        param = re.match(r":param\s+(?:\w+\s+)?(\w+):\s*(.*)", s)
        if param:
            now, args = param.group(1), None
            about[now] = param.group(2)
        elif deep == 0 and re.fullmatch(r"(Args|Arguments|Parameters):", s):
            now, args = None, 0
        elif args is not None and s and deep:
            args = args or deep
            entry = re.match(r"(\w+)\s*(?:\([^)]*\))?:\s*(.*)", s)
            if entry and deep <= args:
                now = entry.group(1)
                about[now] = entry.group(2)
            elif now:
                about[now] += " " + s
        elif now and args is None and s and deep:
            about[now] += " " + s
        elif s or not args:
            now, args = None, None
            words.append(line)
    return "\n".join(words).strip(), about


def calls_of(text, file):
    """The tools of other plugins that it calls by a name written out: call("notes.save", ..)."""
    found = {n.args[0].value for n in ast.walk(parsed(text, file))
             if isinstance(n, ast.Call) and n.args and getattr(n.func, "id", getattr(n.func, "attr", "")) in ("call", "pieces")
             and isinstance(n.args[0], ast.Constant) and isinstance(n.args[0].value, str) and re.fullmatch(r"[a-z]\w*\.\w+", n.args[0].value)}
    return sorted(f for f in found if not f.startswith("liquid."))
