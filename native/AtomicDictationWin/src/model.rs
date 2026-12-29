//! The Parakeet TDT v3 int8 model (sherpa-onnx export, 25 European
//! languages). Downloaded from Settings by Atomic (electron/dictation-model-win.mjs
//! carries the same manifest), verified by SHA-256, never bundled.
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};

pub const MODEL_ID: &str = "parakeet-tdt-0.6b-v3-int8";

pub struct ModelFile {
    pub name: &'static str,
    pub size: u64,
    pub sha256: &'static str,
}

pub const FILES: &[ModelFile] = &[
    ModelFile { name: "encoder.int8.onnx", size: 652_184_281, sha256: "acfc2b4456377e15d04f0243af540b7fe7c992f8d898d751cf134c3a55fd2247" },
    ModelFile { name: "decoder.int8.onnx", size: 11_845_275, sha256: "179e50c43d1a9de79c8a24149a2f9bac6eb5981823f2a2ed88d655b24248db4e" },
    ModelFile { name: "joiner.int8.onnx", size: 6_355_277, sha256: "3164c13fc2821009440d20fcb5fdc78bff28b4db2f8d0f0b329101719c0948b3" },
    ModelFile { name: "tokens.txt", size: 93_939, sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d" },
];

#[derive(Debug, PartialEq, Eq)]
pub enum ModelState {
    Installed,
    Missing(Vec<&'static str>),
}

pub struct ModelPaths {
    pub encoder: PathBuf,
    pub decoder: PathBuf,
    pub joiner: PathBuf,
    pub tokens: PathBuf,
}

pub fn paths(dir: &Path) -> ModelPaths {
    ModelPaths {
        encoder: dir.join(FILES[0].name),
        decoder: dir.join(FILES[1].name),
        joiner: dir.join(FILES[2].name),
        tokens: dir.join(FILES[3].name),
    }
}

/// Fast check at start: every file present with the expected size. The
/// hashes were checked when Atomic downloaded them (`verify` re-checks).
pub fn state(dir: &Path) -> ModelState {
    let missing: Vec<_> = FILES
        .iter()
        .filter(|f| std::fs::metadata(dir.join(f.name)).map(|m| m.len() != f.size).unwrap_or(true))
        .map(|f| f.name)
        .collect();
    if missing.is_empty() { ModelState::Installed } else { ModelState::Missing(missing) }
}

pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Full check (hashes); used by `--check`.
pub fn verify(dir: &Path) -> Vec<&'static str> {
    FILES
        .iter()
        .filter(|f| sha256_file(&dir.join(f.name)).map(|h| h != f.sha256).unwrap_or(true))
        .map(|f| f.name)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_dir_lists_every_file() {
        let dir = std::env::temp_dir().join("atomic-dictation-win-none");
        assert_eq!(state(&dir), ModelState::Missing(FILES.iter().map(|f| f.name).collect()));
    }

    #[test]
    fn wrong_size_counts_as_missing() {
        let dir = std::env::temp_dir().join(format!("adw-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("tokens.txt"), b"short").unwrap();
        match state(&dir) {
            ModelState::Missing(m) => assert!(m.contains(&"tokens.txt")),
            _ => panic!("expected missing"),
        }
        assert_eq!(sha256_file(&dir.join("tokens.txt")).unwrap(), "f9b0078b5df596d2ea19010c001bbd009e651de2c57e8fb7e355f31eb9d3f739");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn manifest_matches_the_electron_copy() {
        let js = include_str!("../../../electron/dictation-model-win.mjs");
        for f in FILES {
            assert!(js.contains(f.sha256), "{} hash missing from dictation-model-win.mjs", f.name);
            assert!(js.contains(&f.size.to_string()), "{} size missing from dictation-model-win.mjs", f.name);
        }
    }
}
