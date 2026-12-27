// Zero-dependency JSON-RPC 2.0 (protocolVersion: 2) kit for direct Stage 0 Rust Liquid plugins.
// Compiles offline in <0.3s with `rustc --edition=2021 -O main.rs -o my-plugin`.
// Include from main.rs via `#[path = "kit.rs"] mod kit;` (or copy alongside main.rs).
use std::collections::BTreeMap;
use std::io::{self, BufRead, BufReader, Write};

#[derive(Clone, Debug)]
pub enum J {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<J>),
    Obj(BTreeMap<String, J>),
}

impl J {
    pub fn as_str(&self) -> Option<&str> { match self { J::Str(s) => Some(s), _ => None } }
    pub fn as_u64(&self) -> Option<u64> { match self { J::Num(n) if *n >= 0.0 => Some(*n as u64), _ => None } }
    pub fn as_bool(&self) -> Option<bool> { match self { J::Bool(b) => Some(*b), _ => None } }
    pub fn as_arr(&self) -> Option<&[J]> { match self { J::Arr(a) => Some(a), _ => None } }
    pub fn get(&self, k: &str) -> &J { match self { J::Obj(m) => m.get(k).unwrap_or(&J::Null), _ => &J::Null } }
    pub fn to_json(&self) -> String {
        match self {
            J::Null => "null".into(),
            J::Bool(b) => if *b { "true" } else { "false" }.into(),
            J::Num(n) => if n.fract() == 0.0 && n.abs() < 1e15 { format!("{}", *n as i64) } else { format!("{n}") },
            J::Str(s) => {
                let mut o = String::with_capacity(s.len() + 2);
                o.push('"');
                for c in s.chars() {
                    match c {
                        '"' => o.push_str("\\\""),
                        '\\' => o.push_str("\\\\"),
                        '\n' => o.push_str("\\n"),
                        '\r' => o.push_str("\\r"),
                        '\t' => o.push_str("\\t"),
                        c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
                        c => o.push(c),
                    }
                }
                o.push('"');
                o
            }
            J::Arr(a) => format!("[{}]", a.iter().map(J::to_json).collect::<Vec<_>>().join(",")),
            J::Obj(m) => format!(
                "{{{}}}",
                m.iter()
                    .map(|(k, v)| format!("{}:{}", J::Str(k.clone()).to_json(), v.to_json()))
                    .collect::<Vec<_>>()
                    .join(",")
            ),
        }
    }
}

pub fn obj(pairs: Vec<(&str, J)>) -> J {
    J::Obj(pairs.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

pub fn s(v: &str) -> J { J::Str(v.into()) }

struct Parser<'a> { b: &'a [u8], i: usize }
impl<'a> Parser<'a> {
    fn ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\n' | b'\r' | b'\t') { self.i += 1; }
    }
    fn peek(&mut self) -> Option<u8> { self.ws(); self.b.get(self.i).copied() }
    fn parse_str(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') { return Err("expected string".into()); }
        self.i += 1;
        let mut out = String::new();
        while self.i < self.b.len() {
            let c = self.b[self.i];
            self.i += 1;
            if c == b'"' { return Ok(out); }
            if c == b'\\' {
                if self.i >= self.b.len() { return Err("eof in escape".into()); }
                let e = self.b[self.i];
                self.i += 1;
                match e {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'b' => out.push('\x08'),
                    b'f' => out.push('\x0c'),
                    b'u' if self.i + 4 <= self.b.len() => {
                        let hex = std::str::from_utf8(&self.b[self.i..self.i + 4]).map_err(|_| "bad utf8")?;
                        let code = u32::from_str_radix(hex, 16).map_err(|_| "bad \\u")?;
                        self.i += 4;
                        if let Some(ch) = char::from_u32(code) { out.push(ch); }
                    }
                    _ => out.push(e as char),
                }
            } else {
                let start = self.i - 1;
                while self.i < self.b.len() && self.b[self.i] >= 0x80 && (self.b[self.i] & 0xC0) == 0x80 {
                    self.i += 1;
                }
                out.push_str(std::str::from_utf8(&self.b[start..self.i]).map_err(|_| "bad utf8")?);
            }
        }
        Err("unterminated string".into())
    }
    fn parse_val(&mut self) -> Result<J, String> {
        match self.peek() {
            Some(b'"') => Ok(J::Str(self.parse_str()?)),
            Some(b'[') => {
                self.i += 1;
                let mut a = vec![];
                if self.peek() == Some(b']') { self.i += 1; return Ok(J::Arr(a)); }
                loop {
                    a.push(self.parse_val()?);
                    match self.peek() {
                        Some(b',') => self.i += 1,
                        Some(b']') => { self.i += 1; return Ok(J::Arr(a)); }
                        _ => return Err("bad array".into()),
                    }
                }
            }
            Some(b'{') => {
                self.i += 1;
                let mut m = BTreeMap::new();
                if self.peek() == Some(b'}') { self.i += 1; return Ok(J::Obj(m)); }
                loop {
                    let k = self.parse_str()?;
                    if self.peek() != Some(b':') { return Err("expected :".into()); }
                    self.i += 1;
                    m.insert(k, self.parse_val()?);
                    match self.peek() {
                        Some(b',') => self.i += 1,
                        Some(b'}') => { self.i += 1; return Ok(J::Obj(m)); }
                        _ => return Err("bad object".into()),
                    }
                }
            }
            Some(b't') if self.b[self.i..].starts_with(b"true") => { self.i += 4; Ok(J::Bool(true)) }
            Some(b'f') if self.b[self.i..].starts_with(b"false") => { self.i += 5; Ok(J::Bool(false)) }
            Some(b'n') if self.b[self.i..].starts_with(b"null") => { self.i += 4; Ok(J::Null) }
            Some(c) if c == b'-' || c.is_ascii_digit() => {
                let start = self.i;
                while self.i < self.b.len() && matches!(self.b[self.i], b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9') {
                    self.i += 1;
                }
                let n: f64 = std::str::from_utf8(&self.b[start..self.i]).map_err(|_| "num")?.parse().map_err(|_| "num")?;
                Ok(J::Num(n))
            }
            _ => Err("unexpected token".into()),
        }
    }
}

pub fn parse(line: &str) -> Result<J, String> { Parser { b: line.as_bytes(), i: 0 }.parse_val() }

pub fn send(v: &J) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{}", v.to_json());
    let _ = out.flush();
}

pub fn reply(id: &J, res: J) {
    send(&obj(vec![("jsonrpc", s("2.0")), ("id", id.clone()), ("result", res)]));
}

pub fn reply_err(id: &J, code: i64, msg: &str) {
    send(&obj(vec![
        ("jsonrpc", s("2.0")),
        ("id", id.clone()),
        ("error", obj(vec![("code", J::Num(code as f64)), ("message", s(msg))])),
    ]));
}

pub struct Host<R: BufRead> {
    reader: R,
    next_id: u64,
    pub plugin: String,
    pub data_dir: String,
    pub app_dir: String,
}

impl Host<BufReader<io::Stdin>> {
    pub fn stdio() -> Self {
        Self { reader: BufReader::new(io::stdin()), next_id: 0, plugin: String::new(), data_dir: String::new(), app_dir: String::new() }
    }
}

impl<R: BufRead> Host<R> {
    /// Sends a Plugin -> Host JSON-RPC request, skipping interleaved notifications until our response arrives.
    pub fn ask(&mut self, method: &str, params: J) -> Result<J, String> {
        self.next_id += 1;
        let id = format!("p{}", self.next_id);
        send(&obj(vec![("jsonrpc", s("2.0")), ("id", s(&id)), ("method", s(method)), ("params", params)]));
        let mut line = String::new();
        loop {
            line.clear();
            if self.reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
                return Err("host closed stdin".into());
            }
            let Ok(m) = parse(line.trim()) else { continue };
            if m.get("id").as_str() == Some(id.as_str()) {
                if !matches!(m.get("error"), J::Null) {
                    return Err(m.get("error").get("message").as_str().unwrap_or("host error").into());
                }
                return Ok(m.get("result").clone());
            }
        }
    }

    pub fn call(&mut self, tool: &str, args: J) -> Result<J, String> {
        Ok(self.ask("tools/call", obj(vec![("name", s(tool)), ("arguments", args)]))?.get("value").clone())
    }

    pub fn state_read(&mut self, state: &str, key: &str) -> Result<J, String> {
        Ok(self.ask("state/read", obj(vec![("state", s(state)), ("key", s(key))]))?.get("value").clone())
    }

    pub fn state_write(&mut self, state: &str, key: &str, value: J) -> Result<bool, String> {
        Ok(self.ask("state/write", obj(vec![("state", s(state)), ("key", s(key)), ("value", value)]))?.get("value").as_bool().unwrap_or(false))
    }

    pub fn state_list(&mut self, state: &str, from: Option<&str>, limit: Option<u64>, last: bool) -> Result<Vec<J>, String> {
        let mut p = vec![("state", s(state)), ("last", J::Bool(last))];
        if let Some(f) = from { p.push(("from", s(f))); }
        if let Some(l) = limit { p.push(("limit", J::Num(l as f64))); }
        Ok(self.ask("state/list", obj(p))?.get("value").as_arr().unwrap_or(&[]).to_vec())
    }

    /// Main JSON-RPC 2.0 loop (`protocolVersion: 2`).
    pub fn serve<F>(&mut self, tools: J, mut on_call: F)
    where
        F: FnMut(&mut Self, &str, &J) -> Result<J, String>,
    {
        let mut line = String::new();
        loop {
            line.clear();
            if self.reader.read_line(&mut line).unwrap_or(0) == 0 { break; }
            let trimmed = line.trim();
            if trimmed.is_empty() { continue; }
            let Ok(m) = parse(trimmed) else { continue };
            let id = m.get("id").clone();
            match m.get("method").as_str().unwrap_or("") {
                "initialize" => {
                    let p = m.get("params");
                    if let Some(v) = p.get("plugin").as_str() { self.plugin = v.into(); }
                    if let Some(v) = p.get("dataDir").as_str() { self.data_dir = v.into(); }
                    if let Some(v) = p.get("appDir").as_str() { self.app_dir = v.into(); }
                    reply(&id, obj(vec![
                        ("protocolVersion", J::Num(2.0)),
                        ("capabilities", obj(vec![("tools", tools.clone())])),
                    ]));
                }
                "lifecycle/activate" => reply(&id, obj(vec![])),
                "shutdown" => { reply(&id, obj(vec![])); break; }
                "tools/call" => {
                    let p = m.get("params");
                    let name = p.get("name").as_str().unwrap_or("").to_string();
                    let args = p.get("arguments").clone();
                    match on_call(self, &name, &args) {
                        Ok(v) => reply(&id, obj(vec![("value", v)])),
                        Err(e) => reply_err(&id, -32603, &e),
                    }
                }
                _ => if !matches!(id, J::Null) { reply_err(&id, -32601, "method not found"); },
            }
        }
    }
}
