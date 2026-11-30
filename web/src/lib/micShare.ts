// Notices when sharing the microphone with the speech recognition has failed.
//
// On some Android phones the browser's speech recognition and the page cannot both use the
// microphone. The page then hears sound (the level bar moves) but no captions ever arrive.
// This watches for exactly that: a few seconds of clearly loud sound with no caption at all.
// It has no browser dependencies and can be tested with plain numbers.

export class ShareWatch {
  private loudMs = 0;
  private last: number | null = null;
  private heard = false;

  /**
   * @param limitMs how much loud sound, without any caption, counts as a failure
   * @param loudRms how loud (0 to 1) sound has to be to count as someone talking
   */
  constructor(private readonly limitMs = 5000, private readonly loudRms = 0.03) {}

  /** One microphone loudness reading, with the time it was taken in milliseconds. */
  level(rms: number, nowMs: number): void {
    // A long gap between readings (a busy phone, a paused page) must not count as talking
    if (this.last !== null && rms >= this.loudRms) this.loudMs += Math.min(nowMs - this.last, 250);
    this.last = nowMs;
  }

  /** Any caption at all, even a half-finished one, shows that sharing works. */
  gotCaption(): void {
    this.heard = true;
  }

  get failed(): boolean {
    return !this.heard && this.loudMs >= this.limitMs;
  }
}
