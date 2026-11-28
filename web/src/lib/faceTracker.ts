// Follows faces from frame to frame and estimates who is speaking.
// Same method as the server version (backend/arcs/face/tracker.py on the `server-version`
// branch). All times are in seconds.
import { SpeakerFusion } from './speakerFusion';

/** One face found in a frame. Positions are fractions of the frame, from 0 to 1. */
export interface Detection {
  x: number;
  y: number;
  width: number;
  height: number;
  /** 0 closed, 1 wide open */
  mouthOpen: number;
}

export interface Face {
  /** Stays the same for as long as the face is followed */
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  mouthActivity: number;
  speaking: boolean;
  /** How well the lips follow the sound, 0 to 1 */
  speakerScore: number;
}

interface Track {
  id: number;
  box: Detection;
  lastSeen: number;
  mouth: [time: number, open: number][];
}

// Minimum overlap for a detection to count as the same face as last frame
const MIN_IOU = 0.2;

function iou(a: Detection, b: Detection): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / (a.width * a.height + b.width * b.height - w * h);
}

export interface TrackerOptions {
  forgetAfterS?: number;
  activityWindowS?: number;
  speakingThreshold?: number;
  fusion?: SpeakerFusion;
}

/** Holds the state for one video stream. */
export class FaceTracker {
  /** The face whose lips match the sound, when a fusion is attached and it has an answer */
  activeSpeakerId: number | null = null;

  private forgetAfterS: number;
  private activityWindowS: number;
  private speakingThreshold: number;
  private fusion?: SpeakerFusion;
  private tracks: Track[] = [];
  private nextId = 0;

  constructor(options: TrackerOptions = {}) {
    this.forgetAfterS = options.forgetAfterS ?? 1.0;
    this.activityWindowS = options.activityWindowS ?? 0.8;
    this.speakingThreshold = options.speakingThreshold ?? 0.08;
    this.fusion = options.fusion;
  }

  /** Tell the tracker how loud the microphone is right now (RMS, 0-1). */
  pushAudioLevel(rms: number, now: number): void {
    this.fusion?.addAudio(rms, now);
  }

  /** Take the faces found in the next frame and return them with ids and speaking state. */
  update(detections: Detection[], now: number): Face[] {
    this.tracks = this.tracks.filter((t) => now - t.lastSeen <= this.forgetAfterS);
    const unmatched = [...this.tracks];
    const faces: Face[] = [];

    for (const detection of detections) {
      let track: Track | undefined;
      for (const candidate of unmatched) {
        if (!track || iou(candidate.box, detection) > iou(track.box, detection)) track = candidate;
      }
      if (!track || iou(track.box, detection) < MIN_IOU) {
        track = { id: this.nextId++, box: detection, lastSeen: now, mouth: [] };
        this.tracks.push(track);
      } else {
        unmatched.splice(unmatched.indexOf(track), 1);
      }
      track.box = detection;
      track.lastSeen = now;

      // Speech shows up as the mouth opening and closing, so activity is
      // the range of mouthOpen over the last moment, not its current value
      track.mouth.push([now, detection.mouthOpen]);
      while (track.mouth[0][0] < now - this.activityWindowS) track.mouth.shift();
      let low = Infinity, high = -Infinity;
      for (const [, open] of track.mouth) { low = Math.min(low, open); high = Math.max(high, open); }
      const activity = Math.min(1, high - low);
      this.fusion?.observe(track.id, detection.mouthOpen, now);

      faces.push({
        id: track.id,
        x: detection.x,
        y: detection.y,
        width: detection.width,
        height: detection.height,
        mouthActivity: activity,
        speaking: activity >= this.speakingThreshold,
        speakerScore: 0,
      });
    }

    if (this.fusion) {
      const { speaker, scores } = this.fusion.update(faces.map((f) => f.id), now);
      this.activeSpeakerId = speaker;
      for (const face of faces) face.speakerScore = scores.get(face.id) ?? 0;
    }
    return faces;
  }
}
