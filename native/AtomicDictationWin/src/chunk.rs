//! Cuts a take's audio into 5 to 20 s chunks at pauses, each decoded on its
//! own with no carried-over text. Port of DictationCore's ChunkPlanner
//! (Mabel PR #37: long takes never become word salad).

pub struct ChunkPlanner {
    sample_rate: usize,
    minimum: usize,
    maximum: usize,
    silence_window: usize,
    silence_level: f32,
    samples: Vec<f32>,
}

impl Default for ChunkPlanner {
    fn default() -> Self {
        Self::new(16_000, 5.0, 20.0, 0.4, 0.01)
    }
}

impl ChunkPlanner {
    pub fn new(sample_rate: usize, min_s: f64, max_s: f64, silence_s: f64, silence_level: f32) -> Self {
        let sec = |s: f64| (s * sample_rate as f64) as usize;
        Self { sample_rate, minimum: sec(min_s), maximum: sec(max_s), silence_window: sec(silence_s).max(1), silence_level, samples: Vec::new() }
    }

    pub fn buffered_seconds(&self) -> f64 {
        self.samples.len() as f64 / self.sample_rate as f64
    }

    /// Add audio; returns any chunks that are ready.
    pub fn append(&mut self, new: &[f32]) -> Vec<Vec<f32>> {
        self.samples.extend_from_slice(new);
        let mut ready = Vec::new();
        while let Some(cut) = self.cut_point() {
            ready.push(self.samples.drain(..cut).collect());
        }
        ready
    }

    /// What is left at the end of a take; None when it is silence or tiny.
    pub fn flush(&mut self) -> Option<Vec<f32>> {
        let rest = std::mem::take(&mut self.samples);
        let long_enough = rest.len() as f64 / self.sample_rate as f64 >= 0.3;
        (long_enough && rms(&rest) >= self.silence_level / 2.0).then_some(rest)
    }

    pub fn reset(&mut self) {
        self.samples.clear();
    }

    fn cut_point(&self) -> Option<usize> {
        let n = self.samples.len();
        if n < self.minimum || n == 0 {
            return None;
        }
        if n >= self.maximum {
            return Some(self.maximum);
        }
        let tail = &self.samples[n.saturating_sub(self.silence_window)..];
        (rms(tail) < self.silence_level).then_some(n)
    }
}

pub fn rms(s: &[f32]) -> f32 {
    if s.is_empty() {
        return 0.0;
    }
    (s.iter().map(|x| x * x).sum::<f32>() / s.len() as f32).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(seconds: f64) -> Vec<f32> {
        (0..(seconds * 16_000.0) as usize).map(|i| ((i as f32) * 0.05).sin() * 0.3).collect()
    }

    #[test]
    fn short_speech_waits() {
        let mut p = ChunkPlanner::default();
        assert!(p.append(&tone(3.0)).is_empty());
        assert!((p.buffered_seconds() - 3.0).abs() < 0.01);
    }

    #[test]
    fn cuts_at_a_pause_after_the_minimum() {
        let mut p = ChunkPlanner::default();
        assert!(p.append(&tone(6.0)).is_empty());
        let ready = p.append(&vec![0.0; 8_000]);
        assert_eq!(ready.len(), 1);
        assert_eq!(ready[0].len(), 6 * 16_000 + 8_000);
        assert_eq!(p.buffered_seconds(), 0.0);
    }

    #[test]
    fn never_longer_than_the_maximum() {
        let mut p = ChunkPlanner::default();
        let ready = p.append(&tone(45.0));
        assert_eq!(ready.len(), 2);
        assert!(ready.iter().all(|c| c.len() == 20 * 16_000));
        assert!((p.buffered_seconds() - 5.0).abs() < 0.01);
    }

    #[test]
    fn flush_drops_silence_and_tiny_tails() {
        let mut p = ChunkPlanner::default();
        p.append(&vec![0.0; 16_000]);
        assert!(p.flush().is_none());
        p.append(&tone(0.1));
        assert!(p.flush().is_none());
        p.append(&tone(1.0));
        assert_eq!(p.flush().map(|c| c.len()), Some(16_000));
    }
}
