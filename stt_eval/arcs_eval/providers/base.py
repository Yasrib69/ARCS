"""What every provider under test has to do, and the shared way audio is streamed to it."""

import asyncio
import time
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from ..metrics import SAMPLE_RATE

CHUNK_MS = 100           # audio is sent in pieces this long, as a microphone would deliver it
TRAILING_SILENCE_S = 2.0  # quiet sent after the clip, so the provider notices the speech has ended


@dataclass
class Event:
    """The caption as it stood at one moment."""

    # Seconds since the first audio was sent. The clip is streamed at its real speed,
    # so this is also a position on the clip's own timeline.
    t: float
    # Everything recognised so far in this clip
    text: str
    # True when the provider will not change this text any more
    final: bool


class ProviderError(Exception):
    """The provider could not be used at all (missing key, refused connection, not installed)."""


class Provider(ABC):
    name: str
    # Where the audio is processed, for the report
    runs: str

    @abstractmethod
    async def transcribe(self, pcm: bytes) -> list[Event]:
        """Stream one clip (16-bit mono PCM at 16 kHz) at real speed and return every caption update."""

    async def prepare(self) -> None:
        """Load anything slow once, before the first clip, so it is not counted as latency."""


class Clock:
    """Times caption updates against the moment the first audio was sent."""

    def __init__(self):
        self.start: float | None = None

    def begin(self) -> None:
        self.start = time.perf_counter()

    def now(self) -> float:
        return 0.0 if self.start is None else time.perf_counter() - self.start


async def stream_realtime(send: Callable[[bytes], Awaitable[None]], pcm: bytes, clock: Clock) -> None:
    """Send the clip, then some silence, in CHUNK_MS pieces at the speed it was spoken.

    Each piece goes out when a microphone would have finished recording it, so a caption's
    arrival time can be compared directly with when its words were said.
    """
    chunk_bytes = SAMPLE_RATE * 2 * CHUNK_MS // 1000
    pcm += bytes(int(TRAILING_SILENCE_S * SAMPLE_RATE) * 2)
    clock.begin()
    for i, offset in enumerate(range(0, len(pcm), chunk_bytes)):
        due = (i + 1) * CHUNK_MS / 1000
        delay = due - clock.now()
        if delay > 0:
            await asyncio.sleep(delay)
        await send(pcm[offset : offset + chunk_bytes])
