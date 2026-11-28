"""The measurements: word error rate, where speech starts and ends in a clip, and summaries."""

import math
import re
import statistics
from dataclasses import dataclass

import numpy as np

SAMPLE_RATE = 16000

# ---------- word error rate ----------

_NUMBERS = {
    "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four", "5": "five",
    "6": "six", "7": "seven", "8": "eight", "9": "nine", "10": "ten",
}


def normalize(text: str) -> list[str]:
    """Split text into comparable words.

    Providers differ in capitals, punctuation and how they write small numbers. None of
    that is a recognition error, so it is removed before counting.
    """
    text = text.lower().replace("’", "'")
    text = re.sub(r"[^a-z0-9' ]+", " ", text)
    words = [word.strip("'") for word in text.split()]
    return [_NUMBERS.get(word, word) for word in words if word]


@dataclass
class WordErrors:
    substitutions: int
    deletions: int
    insertions: int
    reference_words: int

    @property
    def wer(self) -> float:
        """Errors per reference word. Can exceed 1 when many extra words are inserted."""
        errors = self.substitutions + self.deletions + self.insertions
        return errors / self.reference_words if self.reference_words else float(errors > 0)


def word_errors(reference: str, hypothesis: str) -> WordErrors:
    """Count the fewest word substitutions, deletions and insertions that turn the
    reference transcript into what the provider returned."""
    ref, hyp = normalize(reference), normalize(hypothesis)
    # best[j] = (errors, substitutions, deletions, insertions) for ref[:i] against hyp[:j]
    best = [(j, 0, 0, j) for j in range(len(hyp) + 1)]
    for i in range(1, len(ref) + 1):
        row = [(i, 0, i, 0)]
        for j in range(1, len(hyp) + 1):
            if ref[i - 1] == hyp[j - 1]:
                row.append(best[j - 1])
                continue
            sub, dele, ins = best[j - 1], best[j], row[j - 1]
            row.append(min(
                (sub[0] + 1, sub[1] + 1, sub[2], sub[3]),
                (dele[0] + 1, dele[1], dele[2] + 1, dele[3]),
                (ins[0] + 1, ins[1], ins[2], ins[3] + 1),
            ))
        best = row
    _, substitutions, deletions, insertions = best[-1]
    return WordErrors(substitutions, deletions, insertions, len(ref))


# ---------- where the speech is ----------

def speech_bounds(audio: np.ndarray, frame_s: float = 0.02, below_peak_db: float = 30.0) -> tuple[float, float]:
    """Return the times (seconds) at which speech starts and ends in a clean recording.

    A frame counts as speech when its loudness is within `below_peak_db` of the loudest
    frame. Run this on the clean recording, before noise is added or the level is changed.
    """
    size = int(frame_s * SAMPLE_RATE)
    frames = len(audio) // size
    if not frames:
        return 0.0, len(audio) / SAMPLE_RATE
    rms = np.sqrt(np.mean(audio[: frames * size].reshape(frames, size) ** 2, axis=1))
    threshold = rms.max() * 10 ** (-below_peak_db / 20)
    loud = np.nonzero(rms > threshold)[0]
    if not len(loud):
        return 0.0, len(audio) / SAMPLE_RATE
    return float(loud[0] * frame_s), float((loud[-1] + 1) * frame_s)


# ---------- summaries ----------

@dataclass
class Summary:
    n: int
    mean: float
    std: float
    median: float
    low: float
    high: float


def summarize(values: list[float]) -> Summary | None:
    """Average and spread of a list of measurements (sample standard deviation)."""
    values = [v for v in values if v is not None and not math.isnan(v)]
    if not values:
        return None
    return Summary(
        n=len(values),
        mean=statistics.fmean(values),
        std=statistics.stdev(values) if len(values) > 1 else 0.0,
        median=statistics.median(values),
        low=min(values),
        high=max(values),
    )
