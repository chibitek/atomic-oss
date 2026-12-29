//! atomic-dictation-win: Parakeet TDT v3 (sherpa-onnx) speech engine for
//! Atomic Dictation on Windows. Started by electron/dictation-win.mjs only
//! when the model is downloaded; talks line-delimited JSON on stdio
//! (src/protocol.rs). The microphone is open only during a take; audio and
//! text are never written to disk or logged.
//!
//!   atomic-dictation-win --model <dir> [--threads N] [--check | --wav <file>]
//!
//! `--wav` runs a file through the same chunking, decode and integrity gate
//! and prints its `final` lines: the self-test the Windows build runs.
use atomic_dictation_win::{chunk::ChunkPlanner, integrity, model, protocol, resample, VERSION};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig, OfflineTransducerModelConfig, Wave};
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};

const SAMPLE_RATE: u32 = 16_000;

enum Event {
    Cmd(protocol::Command),
    Audio(Vec<f32>),
    StdinClosed,
}

enum Job {
    Chunk { take: u64, samples: Vec<f32> },
    End { take: u64, cancelled: bool },
}

#[derive(Clone)]
struct Out(Arc<Mutex<std::io::Stdout>>);
impl Out {
    fn send(&self, line: String) {
        if let Ok(mut o) = self.0.lock() {
            let _ = writeln!(o, "{line}");
            let _ = o.flush();
        }
    }
}

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let out = Out(Arc::new(Mutex::new(std::io::stdout())));
    let Some(dir) = arg(&args, "--model").map(PathBuf::from) else {
        out.send(protocol::error("model-missing"));
        std::process::exit(2);
    };
    let threads: i32 = arg(&args, "--threads").and_then(|t| t.parse().ok()).unwrap_or_else(|| {
        std::thread::available_parallelism().map(|n| (n.get() as i32 / 2).clamp(1, 4)).unwrap_or(2)
    });

    if let model::ModelState::Missing(_) = model::state(&dir) {
        out.send(protocol::error("model-missing"));
        std::process::exit(2);
    }
    if args.iter().any(|a| a == "--check") {
        let bad = model::verify(&dir);
        out.send(serde_json::json!({ "type": "check", "engine": protocol::ENGINE, "version": VERSION, "ok": bad.is_empty(), "bad": bad }).to_string());
        std::process::exit(if bad.is_empty() { 0 } else { 1 });
    }

    if let Some(wav) = arg(&args, "--wav") {
        let Some(recognizer) = load(&dir, threads) else {
            out.send(protocol::error("engine-failed"));
            std::process::exit(3);
        };
        let Some(wave) = Wave::read(&wav) else {
            out.send(protocol::error("wav-unreadable"));
            std::process::exit(4);
        };
        let mono = resample::to_mono(wave.samples(), 1);
        let samples = resample::Resampler::new(wave.sample_rate() as u32, SAMPLE_RATE).process(&mono);
        let mut planner = ChunkPlanner::default();
        let mut chunks = planner.append(&samples);
        chunks.extend(planner.flush());
        for chunk in chunks {
            if let Some(text) = decode(&recognizer, &chunk) {
                out.send(protocol::final_text(&text));
            }
        }
        out.send(protocol::ended(false, None));
        return;
    }

    // Decode thread: owns the recognizer, loaded once and kept warm (Mabel PR #30).
    let (job_tx, job_rx) = channel::<Job>();
    let current_take = Arc::new(AtomicU64::new(0));
    {
        let out = out.clone();
        let current_take = current_take.clone();
        let dir = dir.clone();
        std::thread::spawn(move || {
            let Some(recognizer) = load(&dir, threads) else {
                out.send(protocol::error("engine-failed"));
                std::process::exit(3);
            };
            out.send(protocol::hello(VERSION, threads));
            for job in job_rx {
                match job {
                    Job::Chunk { take, samples } => {
                        if take != current_take.load(Ordering::SeqCst) {
                            continue;
                        }
                        let text = decode(&recognizer, &samples);
                        if take != current_take.load(Ordering::SeqCst) {
                            continue;
                        }
                        if let Some(text) = text {
                            out.send(protocol::final_text(&text));
                        }
                    }
                    Job::End { take, cancelled } => {
                        if take == current_take.load(Ordering::SeqCst) || cancelled {
                            out.send(protocol::ended(cancelled, None));
                            out.send(protocol::status("idle"));
                        }
                    }
                }
            }
        });
    }

    let (tx, rx) = channel::<Event>();
    spawn_stdin(tx.clone());

    let mut planner = ChunkPlanner::default();
    let mut stream: Option<cpal::Stream> = None;
    let mut take: u64 = 0;

    for event in rx {
        match event {
            Event::Cmd(protocol::Command::Start) => {
                if stream.is_some() {
                    continue;
                }
                take += 1;
                current_take.store(take, Ordering::SeqCst);
                planner.reset();
                match open_mic(tx.clone()) {
                    Ok(s) => {
                        stream = Some(s);
                        out.send(protocol::status("recording"));
                    }
                    Err(code) => out.send(protocol::error(code)),
                }
            }
            Event::Cmd(protocol::Command::Stop) => {
                if stream.take().is_some() {
                    out.send(protocol::status("transcribing"));
                    if let Some(rest) = planner.flush() {
                        let _ = job_tx.send(Job::Chunk { take, samples: rest });
                    }
                    let _ = job_tx.send(Job::End { take, cancelled: false });
                }
            }
            Event::Cmd(protocol::Command::Cancel) => {
                if stream.take().is_some() {
                    planner.reset();
                    // Any queued chunk of this take is now stale and dropped.
                    current_take.store(u64::MAX, Ordering::SeqCst);
                    let _ = job_tx.send(Job::End { take, cancelled: true });
                }
            }
            Event::Cmd(protocol::Command::Ping) => out.send(protocol::pong()),
            Event::Cmd(protocol::Command::Quit) | Event::StdinClosed => break,
            Event::Audio(samples) => {
                if stream.is_none() {
                    continue;
                }
                for chunk in planner.append(&samples) {
                    let _ = job_tx.send(Job::Chunk { take, samples: chunk });
                }
            }
        }
    }
    drop(stream);
}

fn load(dir: &std::path::Path, threads: i32) -> Option<OfflineRecognizer> {
    let p = model::paths(dir);
    let s = |p: &PathBuf| Some(p.to_string_lossy().into_owned());
    let mut config = OfflineRecognizerConfig::default();
    config.model_config.transducer = OfflineTransducerModelConfig { encoder: s(&p.encoder), decoder: s(&p.decoder), joiner: s(&p.joiner) };
    config.model_config.tokens = s(&p.tokens);
    config.model_config.model_type = Some("nemo_transducer".into());
    config.model_config.num_threads = threads;
    config.model_config.provider = Some("cpu".into());
    OfflineRecognizer::create(&config)
}

/// One chunk, decoded on its own (no carried-over text), through the gate.
fn decode(recognizer: &OfflineRecognizer, samples: &[f32]) -> Option<String> {
    let stream = recognizer.create_stream();
    stream.accept_waveform(SAMPLE_RATE as i32, samples);
    recognizer.decode(&stream);
    stream.get_result().and_then(|r| integrity::accept(&r.text))
}

fn spawn_stdin(tx: Sender<Event>) {
    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        for line in stdin.lock().lines() {
            let Ok(line) = line else { break };
            if let Some(cmd) = protocol::parse(&line) {
                if tx.send(Event::Cmd(cmd)).is_err() {
                    return;
                }
            }
        }
        let _ = tx.send(Event::StdinClosed);
    });
}

/// Default input device through WASAPI, downmixed and resampled to 16 kHz.
fn open_mic(tx: Sender<Event>) -> Result<cpal::Stream, &'static str> {
    let host = cpal::default_host();
    let device = host.default_input_device().ok_or("microphone-failed")?;
    let config = device.default_input_config().map_err(|_| "microphone-failed")?;
    let channels = config.channels() as usize;
    let mut resampler = resample::Resampler::new(config.sample_rate().0, SAMPLE_RATE);
    let err = |_e| {};
    let stream = match config.sample_format() {
        cpal::SampleFormat::F32 => device.build_input_stream(
            &config.into(),
            move |data: &[f32], _| { let _ = tx.send(Event::Audio(resampler.process(&resample::to_mono(data, channels)))); },
            err,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            &config.into(),
            move |data: &[i16], _| {
                let f: Vec<f32> = data.iter().map(|s| *s as f32 / 32768.0).collect();
                let _ = tx.send(Event::Audio(resampler.process(&resample::to_mono(&f, channels))));
            },
            err,
            None,
        ),
        _ => return Err("microphone-failed"),
    }
    .map_err(|_| "microphone-failed")?;
    stream.play().map_err(|_| "microphone-failed")?;
    Ok(stream)
}
