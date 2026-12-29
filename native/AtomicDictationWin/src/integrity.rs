//! Fail-closed gate on each chunk's text, port of DictationCore's
//! TranscriptIntegrity: empty text, known silence hallucinations and
//! repetition loops are never typed.

const SILENCE_HALLUCINATIONS: &[&str] = &[
    "thanks for watching", "thank you for watching", "thanks for watching please subscribe",
    "please subscribe", "like and subscribe", "thank you", "thanks", "you", "okay", "ok", "bye",
];

pub fn words(text: &str) -> Vec<String> {
    text.split_whitespace()
        .map(|w| w.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase())
        .filter(|w| !w.is_empty())
        .collect()
}

/// The chunk's text, or None when it must not be inserted.
pub fn accept(text: &str) -> Option<String> {
    let trimmed = text.trim();
    let tokens = words(trimmed);
    if tokens.is_empty() {
        return None;
    }
    let joined = tokens.join(" ");
    if SILENCE_HALLUCINATIONS.contains(&joined.as_str()) {
        return None;
    }
    Some(collapse_loops(trimmed))
}

/// A decoder stuck in a loop repeats a phrase; keep it twice at most.
pub fn collapse_loops(text: &str) -> String {
    let mut tokens: Vec<String> = text.split(' ').filter(|t| !t.is_empty()).map(String::from).collect();
    if tokens.len() < 6 {
        return text.to_string();
    }
    let lower = |v: &[String]| v.iter().map(|s| s.to_lowercase()).collect::<Vec<_>>();
    let mut changed = false;
    for size in 1..=4 {
        let mut i = 0;
        while i + size * 3 <= tokens.len() {
            let phrase = lower(&tokens[i..i + size]);
            let mut repeats = 1;
            while i + size * (repeats + 1) <= tokens.len()
                && lower(&tokens[i + size * repeats..i + size * (repeats + 1)]) == phrase
            {
                repeats += 1;
            }
            if repeats >= 3 {
                tokens.drain(i + size * 2..i + size * repeats);
                changed = true;
            }
            i += 1;
        }
    }
    if changed { tokens.join(" ") } else { text.to_string() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drops_empty_and_hallucinations() {
        assert_eq!(accept("   "), None);
        assert_eq!(accept("Thanks for watching!"), None);
        assert_eq!(accept("you"), None);
        assert_eq!(accept("Send the report today."), Some("Send the report today.".into()));
    }

    #[test]
    fn collapses_loops() {
        assert_eq!(collapse_loops("and then and then and then and then we left"), "and then and then we left");
        assert_eq!(collapse_loops("go go go go go go"), "go go");
        assert_eq!(collapse_loops("a normal sentence with no loops at all"), "a normal sentence with no loops at all");
    }
}
