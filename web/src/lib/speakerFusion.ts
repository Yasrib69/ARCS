// Decides who is talking by matching mouth movement to the sound.
//
// Mouth movement alone is a weak clue: a listener who nods, smiles or chews moves their
// mouth too. Speech has a stronger signature: the loudness of the voice rises and falls
// in step with the speaker's mouth. For every face this keeps a short history of how much
// the mouth moved, compares it with the history of the microphone loudness, and the face
// whose lips best follow the sound is the speaker.
//
// This is the same method as the server version (backend/arcs/face/speaker.py on the
// `server-version` branch), so the two can be compared.
// It has no camera or microphone dependencies and can be tested with plain numbers:
// feed it with `observe` (one mouth sample per face per frame) and `addAudio` (one
// loudness sample per audio reading), then call `update` to get the current speaker.
// All times are in seconds.

// Mouth movement smaller than this between two frames is detector jitter, not speech
const JITTER = 0.01;

type Sample = [time: number, value: number];

export interface FusionOptions {
  windowS?: number;
  gridHz?: number;
  minAudioRms?: number;
  maxLagS?: number;
  minScore?: number;
  motionFloor?: number;
  switchMargin?: number;
  switchHoldS?: number;
  releaseS?: number;
  recencyS?: number;
}

/** Pearson correlation where the samples with a larger weight count more. */
function weightedCorr(a: number[], b: number[], w: number[]): number {
  let total = 0;
  for (const x of w) total += x;
  let meanA = 0, meanB = 0;
  for (let i = 0; i < w.length; i++) {
    meanA += (w[i] / total) * a[i];
    meanB += (w[i] / total) * b[i];
  }
  let cov = 0, varA = 0, varB = 0;
  for (let i = 0; i < w.length; i++) {
    const p = w[i] / total, da = a[i] - meanA, db = b[i] - meanB;
    cov += p * da * db;
    varA += p * da * da;
    varB += p * db * db;
  }
  const spread = varA * varB;
  return spread > 1e-12 ? cov / Math.sqrt(spread) : 0;
}

function std(values: number[]): number {
  let mean = 0;
  for (const x of values) mean += x / values.length;
  let sum = 0;
  for (const x of values) sum += (x - mean) * (x - mean);
  return Math.sqrt(sum / values.length);
}

export class SpeakerFusion {
  private windowS: number;
  private dt: number;
  private bins: number;
  private minAudioRms: number;
  private maxLag: number;
  private minScore: number;
  private motionFloor: number;
  private switchMargin: number;
  private switchHoldS: number;
  private releaseS: number;
  private weights: number[];

  private audio: Sample[] = [];
  private mouths = new Map<number, Sample[]>();
  private active: number | null = null;
  private lastQualified = 0;
  private challenger: number | null = null;
  private challengerSince = 0;

  constructor(options: FusionOptions = {}) {
    const gridHz = options.gridHz ?? 10;
    const recencyS = options.recencyS ?? 0.25;
    this.windowS = options.windowS ?? 1.0;
    this.dt = 1 / gridHz;
    this.bins = Math.round(this.windowS * gridHz);
    this.minAudioRms = options.minAudioRms ?? 0.01;
    this.maxLag = Math.round((options.maxLagS ?? 0.1) * gridHz);
    this.minScore = options.minScore ?? 0.35;
    this.motionFloor = options.motionFloor ?? 0.04;
    this.switchMargin = options.switchMargin ?? 0.1;
    this.switchHoldS = options.switchHoldS ?? 0.1;
    this.releaseS = options.releaseS ?? 1.5;
    // Recent samples count more than old ones, so the lock follows a change of speaker quickly
    this.weights = Array.from({ length: this.bins }, (_, k) =>
      Math.exp((-(this.bins - 1 - k) * this.dt) / recencyS));
  }

  // ---------- input ----------

  /** One microphone loudness sample (RMS, 0-1), stamped with the time it was taken. */
  addAudio(rms: number, now: number): void {
    this.audio.push([now, rms]);
    this.trim(this.audio, now);
  }

  /** One mouth sample (0 closed, 1 wide open) for a face in the current frame. */
  observe(faceId: number, mouthOpen: number, now: number): void {
    let history = this.mouths.get(faceId);
    if (!history) this.mouths.set(faceId, (history = []));
    history.push([now, mouthOpen]);
    this.trim(history, now);
  }

  private trim(history: Sample[], now: number): void {
    while (history.length && history[0][0] < now - this.windowS - 0.5) history.shift();
  }

  // ---------- decision ----------

  /** Returns the speaker (or null) and a score from 0 to 1 for each face in `faceIds`. */
  update(faceIds: number[], now: number): { speaker: number | null; scores: Map<number, number> } {
    for (const [id, history] of this.mouths) {
      if (faceIds.includes(id)) continue;
      if (!history.length || history[history.length - 1][0] < now - this.windowS) this.mouths.delete(id);
    }
    const audio = this.audioSeries(now);
    const scores = new Map(faceIds.map((id) => [id, this.score(id, audio, now)]));

    // Someone can only be speaking while there is sound
    let loudest = -1;
    for (const [t, rms] of this.audio) if (t >= now - 0.5) loudest = Math.max(loudest, rms);
    if (loudest < this.minAudioRms) for (const id of faceIds) scores.set(id, 0);
    return { speaker: this.choose(scores, now), scores };
  }

  private gridStart(now: number): number {
    return now - this.windowS;
  }

  private audioSeries(now: number): number[] {
    const start = this.gridStart(now);
    const sums = new Array<number>(this.bins).fill(0);
    const counts = new Array<number>(this.bins).fill(0);
    for (const [t, rms] of this.audio) {
      const k = Math.floor((t - start) / this.dt);
      if (k >= 0 && k < this.bins) { sums[k] += rms; counts[k]++; }
    }
    // A bin without a reading repeats the one before it
    let last = 0;
    return sums.map((sum, k) => (counts[k] ? (last = sum / counts[k]) : last));
  }

  private motionSeries(faceId: number, now: number): number[] | null {
    const history = this.mouths.get(faceId);
    if (!history || history.length < 3) return null;
    const start = this.gridStart(now);
    const series = new Array<number>(this.bins).fill(0);
    for (let i = 1; i < history.length; i++) {
      const k = Math.floor((history[i][0] - start) / this.dt);
      if (k >= 0 && k < this.bins) {
        series[k] += Math.max(0, Math.abs(history[i][1] - history[i - 1][1]) - JITTER);
      }
    }
    return series;
  }

  private score(faceId: number, audio: number[], now: number): number {
    const motion = this.motionSeries(faceId, now);
    if (!motion || std(audio) < 1e-6 || std(motion) < 1e-6) return 0;
    let best = 0;
    for (let lag = -this.maxLag; lag <= this.maxLag; lag++) {
      const a = audio.slice(Math.max(0, -lag), this.bins - Math.max(0, lag));
      const m = motion.slice(Math.max(0, lag), this.bins - Math.max(0, -lag));
      const w = this.weights.slice(Math.max(0, lag), this.bins - Math.max(0, -lag));
      if (a.length < 5) continue;
      best = Math.max(best, weightedCorr(a, m, w));
    }
    // A face that barely moves cannot be the speaker, however well it lines up
    let moved = 0, total = 0;
    for (let k = 0; k < this.bins; k++) { moved += this.weights[k] * motion[k]; total += this.weights[k]; }
    const weight = Math.min(1, moved / total / this.motionFloor);
    return Math.max(0, Math.min(1, best * weight));
  }

  private choose(scores: Map<number, number>, now: number): number | null {
    let best: number | null = null;
    for (const [id, score] of scores) if (best === null || score > scores.get(best)!) best = id;
    const qualified = best !== null && scores.get(best)! >= this.minScore;
    if (qualified) this.lastQualified = now;

    if (this.active !== null && !scores.has(this.active)) this.active = null;
    if (this.active === null) {
      if (qualified) this.active = best;
      return this.active;
    }

    const current = scores.get(this.active)!;
    if (qualified && best !== this.active && scores.get(best!)! > current + this.switchMargin) {
      // Someone else leads clearly; switch once that has held for a moment
      if (this.challenger !== best) {
        this.challenger = best;
        this.challengerSince = now;
      }
      if (now - this.challengerSince >= this.switchHoldS) {
        this.active = best;
        this.challenger = null;
      }
    } else {
      this.challenger = null;
    }

    // Silence: let go of the speaker after a while
    if (now - this.lastQualified > this.releaseS) this.active = null;
    return this.active;
  }
}
