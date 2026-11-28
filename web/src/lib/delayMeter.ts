// Measures caption delay in the running app: the time from the moment someone starts
// speaking to the moment the first words of that speech are on screen.
//
// The start of speech is taken from the microphone loudness: sound after a stretch of
// quiet. The end is the moment a caption for a new sentence has been drawn. The loudness
// is read about every 50 ms, so the start can be noticed up to that much late and the
// figure shown can be that much too small. All times are in milliseconds.

/** The requirements document asks for captions within this long. */
export const TARGET_MS = 1000;

const SPEECH_RMS = 0.02;   // louder than this counts as speech
const QUIET_MS = 600;      // this much quiet must come before speech for it to count as a start
const GIVE_UP_MS = 10000;  // a start with no caption after this long was not speech

export interface DelayStats {
  lastMs: number;
  meanMs: number;
  count: number;
}

export class DelayMeter {
  private quietSince: number | null = 0;
  private speechStart: number | null = null;
  private seen = new Set<string>();
  private sum = 0;
  private count = 0;

  /** One microphone loudness reading (RMS, 0-1). */
  audioLevel(rms: number, now: number): void {
    if (rms < SPEECH_RMS) {
      this.quietSince ??= now;
      return;
    }
    if (this.quietSince !== null && now - this.quietSince >= QUIET_MS && this.speechStart === null) {
      this.speechStart = now;
    }
    this.quietSince = null;
    if (this.speechStart !== null && now - this.speechStart > GIVE_UP_MS) this.speechStart = null;
  }

  /** True when this caption is the first one for speech whose start was heard. */
  awaitingCaption(sentence: string): boolean {
    return this.speechStart !== null && !this.seen.has(sentence);
  }

  /** The caption for `sentence` is on screen. Returns the new figures if this was a measurement. */
  captionShown(sentence: string, now: number): DelayStats | null {
    const fresh = !this.seen.has(sentence);
    this.seen.add(sentence);
    if (!fresh || this.speechStart === null) return null;
    const lastMs = now - this.speechStart;
    this.speechStart = null;
    if (lastMs > GIVE_UP_MS) return null;
    this.sum += lastMs;
    this.count++;
    return { lastMs, meanMs: this.sum / this.count, count: this.count };
  }
}
