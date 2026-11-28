"""Builds the fixed audio test set: each sentence in three classroom conditions.

- clean: the recording at a normal speaking level
- quiet: the same recording 20 dB lower, like a soft voice or a distant microphone
- noise: the clean recording with classroom background noise 10 dB below the speech

The sentences come either from Mini LibriSpeech (public-domain audiobooks read by
volunteers, CC BY 4.0, https://www.openslr.org/31/) or from your own recordings. The
background noise is several other voices talking at once, unless you supply a real
classroom recording. The same seed always picks the same clips, so the set can be rebuilt.
"""

import json
import random
import tarfile
import urllib.request
from dataclasses import dataclass
from itertools import zip_longest
from pathlib import Path

import numpy as np

from .audio import db_to_gain, read_wav, resample, rms, set_level, write_wav
from .metrics import SAMPLE_RATE, speech_bounds

LIBRISPEECH_URL = "https://www.openslr.org/resources/31/dev-clean-2.tar.gz"

CLEAN_DBFS = -26.0   # a normal speaking level
QUIET_DB = -20.0     # how much lower the quiet condition is
NOISE_SNR_DB = 10.0  # how much louder the speech is than the classroom noise
LEAD_IN_S = 0.5      # silence before the speech
TAIL_S = 0.3
MIN_S, MAX_S = 5.0, 15.0


@dataclass
class Source:
    id: str
    speaker: str
    sex: str
    reference: str
    path: Path


def _read(path: Path) -> np.ndarray:
    if path.suffix.lower() == ".wav":
        return read_wav(path)
    import soundfile  # reads the FLAC files LibriSpeech uses

    audio, rate = soundfile.read(str(path), dtype="float32", always_2d=True)
    return resample(audio.mean(axis=1), rate)


def download_librispeech(cache: Path) -> Path:
    """Download and unpack Mini LibriSpeech dev-clean-2 (about 126 MB) into `cache`."""
    root = cache / "LibriSpeech"
    if (root / "dev-clean-2").exists():
        return root
    cache.mkdir(parents=True, exist_ok=True)
    archive = cache / "dev-clean-2.tar.gz"
    if not archive.exists():
        print(f"Downloading {LIBRISPEECH_URL} (about 126 MB)...")
        urllib.request.urlretrieve(LIBRISPEECH_URL, archive.with_suffix(".part"))
        archive.with_suffix(".part").replace(archive)
    print("Unpacking...")
    with tarfile.open(archive) as tar:
        tar.extractall(cache, filter="data")
    return root


def librispeech_sources(root: Path) -> list[Source]:
    sexes = {}
    for line in (root / "SPEAKERS.TXT").read_text(encoding="utf-8", errors="replace").splitlines():
        if not line.startswith(";") and "|" in line:
            fields = [field.strip() for field in line.split("|")]
            sexes[fields[0]] = fields[1]
    sources = []
    for transcript in sorted((root / "dev-clean-2").glob("*/*/*.trans.txt")):
        for line in transcript.read_text(encoding="utf-8").splitlines():
            utterance, _, text = line.partition(" ")
            speaker = utterance.split("-")[0]
            sources.append(Source(utterance, speaker, sexes.get(speaker, "?"), text.strip(), transcript.parent / f"{utterance}.flac"))
    return sources


def folder_sources(folder: Path) -> list[Source]:
    """Your own recordings: `name.wav` with its transcript in `name.txt`.

    Name the files `speaker_anything.wav` to say who is speaking.
    """
    sources = []
    for wav in sorted(folder.glob("*.wav")):
        text = wav.with_suffix(".txt")
        if not text.exists():
            raise SystemExit(f"{wav.name} has no transcript: expected {text.name} next to it")
        sources.append(Source(wav.stem, wav.stem.split("_")[0], "?", text.read_text(encoding="utf-8").strip(), wav))
    return sources


def _pick(sources: list[Source], speakers: int, per_speaker: int, rng: random.Random):
    """Choose the test sentences, taking female and male voices in turn where that is known.

    Returns the chosen recordings with their audio, and recordings by other people that
    can be used for background noise.
    """
    by_sex: dict[str, list[str]] = {}
    for speaker in sorted({s.speaker for s in sources}):
        by_sex.setdefault(next(s.sex for s in sources if s.speaker == speaker), []).append(speaker)
    for group in by_sex.values():
        rng.shuffle(group)
    in_turn = [speaker for group in zip_longest(*by_sex.values()) for speaker in group if speaker]

    chosen: list[tuple[Source, np.ndarray]] = []
    spare: list[Source] = []
    picked = 0
    for speaker in in_turn:
        own = [s for s in sources if s.speaker == speaker]
        rng.shuffle(own)
        fitting = []
        if picked < speakers:
            for source in own:
                audio = _read(source.path)
                if MIN_S <= len(audio) / SAMPLE_RATE <= MAX_S:
                    fitting.append((source, audio))
                if len(fitting) == per_speaker:
                    break
        if len(fitting) == per_speaker:
            chosen.extend(fitting)
            picked += 1
        else:
            spare.extend(own[:2])
    return chosen, spare


def _babble(spare: list[Source], rng: random.Random, voices: int = 6, seconds: float = 30.0) -> np.ndarray:
    """Classroom-style background noise: several people talking at once."""
    rng.shuffle(spare)
    total = np.zeros(int(seconds * SAMPLE_RATE), dtype=np.float32)
    used = 0
    for source in spare:
        if used == voices:
            break
        audio = set_level(_read(source.path), CLEAN_DBFS)
        if len(audio):
            total += np.resize(np.roll(audio, rng.randrange(len(audio))), len(total))
            used += 1
    if used < 3:
        raise SystemExit(
            "Not enough other voices to make background noise from. Add more recordings, "
            "or pass a classroom recording with --noise-file."
        )
    return total


def build(sources: list[Source], out: Path, *, speakers: int, per_speaker: int, seed: int,
          noise_file: Path | None, origin: str) -> list[dict]:
    rng = random.Random(seed)
    chosen, spare = _pick(sources, speakers, per_speaker, rng)
    if not chosen:
        raise SystemExit(f"No recordings between {MIN_S:.0f} and {MAX_S:.0f} seconds were found")
    noise = read_wav(noise_file) if noise_file else _babble(spare, rng)

    clips = []
    for source, audio in chosen:
        start, end = speech_bounds(audio)
        speech = set_level(audio[int(start * SAMPLE_RATE) : int(end * SAMPLE_RATE)], CLEAN_DBFS)
        clean = np.concatenate([
            np.zeros(int(LEAD_IN_S * SAMPLE_RATE), dtype=np.float32), speech,
            np.zeros(int(TAIL_S * SAMPLE_RATE), dtype=np.float32),
        ])
        # The noise starts at a different point for every clip
        shifted = np.roll(noise, rng.randrange(len(noise)))
        background = np.resize(shifted, len(clean)).astype(np.float32)
        background *= rms(speech) / (rms(background) * db_to_gain(NOISE_SNR_DB))
        noisy = clean + background
        versions = {"clean": clean, "quiet": clean * 10 ** (QUIET_DB / 20), "noise": noisy}
        for condition, version in versions.items():
            peak = float(np.abs(version).max())
            if peak > 0.99:
                version = version * (0.99 / peak)
            file = f"clips/{source.id}_{condition}.wav"
            write_wav(out / file, version)
            clips.append({
                "id": f"{source.id}_{condition}",
                "file": file,
                "condition": condition,
                "speaker": source.speaker,
                "sex": source.sex,
                "reference": source.reference,
                "speech_start_s": LEAD_IN_S,
                "speech_end_s": round(LEAD_IN_S + len(speech) / SAMPLE_RATE, 3),
                "duration_s": round(len(version) / SAMPLE_RATE, 3),
            })

    manifest = {
        "source": origin,
        "seed": seed,
        "conditions": {
            "clean": f"speech at {CLEAN_DBFS:.0f} dBFS",
            "quiet": f"the clean clip {abs(QUIET_DB):.0f} dB lower",
            "noise": (f"the clean clip with {'a classroom recording' if noise_file else 'several other voices'} "
                      f"{NOISE_SNR_DB:.0f} dB below the speech"),
        },
        "clips": clips,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    for clip in clips:
        (out / clip["file"]).with_suffix(".txt").write_text(clip["reference"] + "\n", encoding="utf-8")
    return clips
