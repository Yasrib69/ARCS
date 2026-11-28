"""Reading, writing and mixing audio. Everything is mono float32 in [-1, 1] at 16 kHz."""

import wave
from pathlib import Path

import numpy as np

from .metrics import SAMPLE_RATE


def resample(audio: np.ndarray, source_rate: int) -> np.ndarray:
    if source_rate == SAMPLE_RATE or not len(audio):
        return audio.astype(np.float32)
    target_len = round(len(audio) * SAMPLE_RATE / source_rate)
    positions = np.linspace(0, len(audio) - 1, target_len)
    return np.interp(positions, np.arange(len(audio)), audio).astype(np.float32)


def read_wav(path: Path) -> np.ndarray:
    """Read a 16-bit PCM WAV file as mono 16 kHz."""
    with wave.open(str(path)) as wav:
        if wav.getsampwidth() != 2:
            raise ValueError(f"{path}: WAV must be 16-bit PCM")
        channels, rate = wav.getnchannels(), wav.getframerate()
        audio = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    return resample(audio, rate)


def to_pcm16(audio: np.ndarray) -> bytes:
    return (np.clip(audio, -1.0, 1.0) * 32767).astype("<i2").tobytes()


def write_wav(path: Path, audio: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(SAMPLE_RATE)
        wav.writeframes(to_pcm16(audio))


def rms(audio: np.ndarray) -> float:
    return float(np.sqrt(np.mean(audio**2))) if len(audio) else 0.0


def db_to_gain(db: float) -> float:
    return 10 ** (db / 20)


def set_level(audio: np.ndarray, target_dbfs: float) -> np.ndarray:
    """Scale the recording so its average loudness is `target_dbfs` (0 dBFS is full scale)."""
    level = rms(audio)
    return audio if level == 0 else audio * (db_to_gain(target_dbfs) / level)
