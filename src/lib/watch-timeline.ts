// Maps a moment on the wall clock to a second of video for Watch-Along's
// on-device transcript. Atomic Dictation says when it heard each phrase; the
// player says where it was and how fast it played. Sampled a few times a
// second, which also covers seeks, pauses and speed changes. Pure code.

export interface PlayerSample {
  wallMs: number;
  /** Seconds into the video at wallMs. */
  videoS: number;
  rate: number;
  playing: boolean;
}

/** How long a timeline remembers samples: past the slowest engine's lag. */
const KEEP_MS = 120_000;

export class PlayerTimeline {
  private samples: PlayerSample[] = [];

  record(sample: PlayerSample): void {
    const last = this.samples.at(-1);
    if (last && sample.wallMs < last.wallMs) return;
    this.samples.push(sample);
    const cutoff = sample.wallMs - KEEP_MS;
    while (this.samples.length > 2 && this.samples[1].wallMs < cutoff) this.samples.shift();
  }

  /** Whole milliseconds into the video at `wallMs`, or null when the
   * timeline does not reach back that far. Between two samples the video is
   * taken to run at the earlier sample's rate, but never past where the next
   * sample found it, so a seek is not smeared across the gap. */
  videoMsAt(wallMs: number): number | null {
    let index = -1;
    for (let i = this.samples.length - 1; i >= 0; i--) {
      if (this.samples[i].wallMs <= wallMs) {
        index = i;
        break;
      }
    }
    if (index < 0) return null;
    const at = this.samples[index];
    let videoS = at.playing ? at.videoS + ((wallMs - at.wallMs) / 1_000) * at.rate : at.videoS;
    const next = this.samples[index + 1];
    if (next && next.videoS >= at.videoS) videoS = Math.min(videoS, next.videoS);
    return Math.max(0, Math.round(videoS * 1_000));
  }
}
