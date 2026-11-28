import { describe, expect, it } from 'vitest';
import { type Detection, FaceTracker } from './faceTracker';
import { SpeakerFusion } from './speakerFusion';

const FPS = 30;

// Speech comes in bursts: 0.3 s of sound, then 0.3 s of quiet
const inBurst = (t: number) => Math.floor(t / 0.3) % 2 === 0;
// A mouth that opens and closes five times a second
const flapping = (t: number) => 0.3 + 0.3 * Math.sin(2 * Math.PI * 5 * t);

/** Runs a conversation and returns who the fusion picked on each frame of the last second. */
function run(mouths: ((t: number) => number)[], audio: (t: number) => number, seconds = 3) {
  const fusion = new SpeakerFusion();
  const picks: (number | null)[] = [];
  const ids = mouths.map((_, i) => i);
  for (let frame = 0; frame < seconds * FPS; frame++) {
    const t = frame / FPS;
    fusion.addAudio(audio(t), t);
    fusion.addAudio(audio(t + 0.5 / FPS), t + 0.5 / FPS);
    mouths.forEach((mouth, id) => fusion.observe(id, mouth(t), t));
    const { speaker } = fusion.update(ids, t);
    if (t >= seconds - 1) picks.push(speaker);
  }
  return picks;
}

const share = (picks: (number | null)[], id: number | null) =>
  picks.filter((pick) => pick === id).length / picks.length;

describe('SpeakerFusion', () => {
  it('picks the face whose mouth moves with the sound, not the one that moves in the gaps', () => {
    const speaker = (t: number) => (inBurst(t) ? flapping(t) : 0.3);
    const listener = (t: number) => (inBurst(t) ? 0.3 : flapping(t));
    const picks = run([listener, speaker], (t) => (inBurst(t) ? 0.1 : 0.002));
    expect(share(picks, 1)).toBeGreaterThan(0.9);
  });

  it('picks nobody while the room is silent, however much mouths move', () => {
    const picks = run([flapping, (t) => flapping(t + 0.07)], () => 0.001);
    expect(share(picks, null)).toBe(1);
  });

  it('picks nobody when the only face keeps its mouth still', () => {
    const picks = run([() => 0.2], (t) => (inBurst(t) ? 0.1 : 0.002));
    expect(share(picks, null)).toBe(1);
  });

  it('lets go of the speaker after the sound stops', () => {
    const speaker = (t: number) => (t < 2 && inBurst(t) ? flapping(t) : 0.3);
    const picks = run([speaker], (t) => (t < 2 && inBurst(t) ? 0.1 : 0.001), 5);
    expect(picks[picks.length - 1]).toBeNull();
  });
});

describe('FaceTracker', () => {
  const face = (x: number, mouthOpen = 0): Detection => ({ x, y: 0.3, width: 0.2, height: 0.3, mouthOpen });

  it('keeps the same id for a face that moves a little between frames', () => {
    const tracker = new FaceTracker();
    const first = tracker.update([face(0.1), face(0.6)], 0);
    const second = tracker.update([face(0.62), face(0.12)], 0.05);
    expect(first.map((f) => f.id)).toEqual([0, 1]);
    expect(second.map((f) => f.id)).toEqual([1, 0]);
  });

  it('gives a new id to a face that comes back after being forgotten', () => {
    const tracker = new FaceTracker();
    tracker.update([face(0.1)], 0);
    expect(tracker.update([face(0.1)], 5)[0].id).toBe(1);
  });

  it('marks a face as speaking when its mouth opens and closes', () => {
    const tracker = new FaceTracker();
    let faces = tracker.update([face(0.1, 0.05)], 0);
    expect(faces[0].speaking).toBe(false);
    faces = tracker.update([face(0.1, 0.4)], 0.1);
    expect(faces[0].speaking).toBe(true);
    expect(faces[0].mouthActivity).toBeCloseTo(0.35);
  });

  it('reports the speaker found by the fusion', () => {
    const tracker = new FaceTracker({ fusion: new SpeakerFusion() });
    for (let frame = 0; frame < 3 * FPS; frame++) {
      const t = frame / FPS;
      tracker.pushAudioLevel(inBurst(t) ? 0.1 : 0.002, t);
      tracker.update([face(0.1, 0.3), face(0.6, inBurst(t) ? flapping(t) : 0.3)], t);
    }
    expect(tracker.activeSpeakerId).toBe(1);
  });
});
