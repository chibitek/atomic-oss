//! Line-delimited JSON over stdio, the same message shapes as the PowerShell
//! helper's speech half (electron/resources/windows/atomic-dictation.ps1), so
//! electron/dictation-win.mjs handles both engines with one `receive`.
//! In: start, stop, cancel, ping, quit. Out: hello, status, final, ended, error, pong.
use serde_json::{json, Value};

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Start,
    Stop,
    Cancel,
    Ping,
    Quit,
}

pub const MAX_LINE: usize = 64 * 1024;

pub fn parse(line: &str) -> Option<Command> {
    if line.len() > MAX_LINE {
        return None;
    }
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    match v.get("type")?.as_str()? {
        "start" => Some(Command::Start),
        "stop" => Some(Command::Stop),
        "cancel" => Some(Command::Cancel),
        "ping" => Some(Command::Ping),
        "quit" => Some(Command::Quit),
        _ => None,
    }
}

pub const ENGINE: &str = "parakeet";

pub fn hello(version: &str, threads: i32) -> String {
    json!({ "type": "hello", "engine": ENGINE, "model": crate::model::MODEL_ID, "version": version, "threads": threads }).to_string()
}
pub fn status(phase: &str) -> String {
    json!({ "type": "status", "engine": ENGINE, "phase": phase }).to_string()
}
/// Parakeet gives no usable per-utterance confidence; integrity already ran.
pub fn final_text(text: &str) -> String {
    json!({ "type": "final", "engine": ENGINE, "text": text, "confidence": 1.0 }).to_string()
}
pub fn ended(cancelled: bool, code: Option<&str>) -> String {
    let mut v = json!({ "type": "ended", "engine": ENGINE, "cancelled": cancelled });
    if let Some(c) = code {
        v["code"] = json!(c);
    }
    v.to_string()
}
pub fn error(code: &str) -> String {
    json!({ "type": "error", "engine": ENGINE, "code": code }).to_string()
}
pub fn pong() -> String {
    json!({ "type": "pong", "engine": ENGINE }).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_commands_and_ignores_junk() {
        assert_eq!(parse(r#"{"type":"start","vocabulary":["Chibitek"]}"#), Some(Command::Start));
        assert_eq!(parse(r#"{"type":"stop"}"#), Some(Command::Stop));
        assert_eq!(parse(r#"{"type":"insert","text":"x"}"#), None);
        assert_eq!(parse("not json"), None);
        assert_eq!(parse(&"x".repeat(MAX_LINE + 1)), None);
    }

    #[test]
    fn messages_match_the_powershell_shapes() {
        let f: Value = serde_json::from_str(&final_text("hi")).unwrap();
        assert_eq!(f["type"], "final");
        assert_eq!(f["text"], "hi");
        assert!(f["confidence"].as_f64().unwrap() > 0.1);
        let e: Value = serde_json::from_str(&ended(true, None)).unwrap();
        assert_eq!(e["cancelled"], true);
        assert!(e.get("code").is_none());
        let e: Value = serde_json::from_str(&ended(false, Some("engine-failed"))).unwrap();
        assert_eq!(e["code"], "engine-failed");
        let h: Value = serde_json::from_str(&hello("0.1.0", 4)).unwrap();
        assert_eq!(h["engine"], "parakeet");
    }
}
