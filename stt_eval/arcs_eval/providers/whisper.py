"""Whisper running on this machine (via faster-whisper).

Whisper transcribes a finished piece of audio; it has no streaming mode of its own. This
uses the method from the ARCS server version (backend/arcs/stt/stream.py on the
`server-version` branch): the sentence so far is transcribed again every fraction of a
second to give interim captions, and a pause ends the sentence. The settings are the
server version's defaults.
"""

import asyncio
import os

import numpy as np

from ..metrics import SAMPLE_RATE
from .base import Clock, Event, Provider, ProviderError, stream_realtime

INTERVAL_S = 0.4        # how often the sentence so far is transcribed again
SILENCE_S = 0.7         # a pause this long ends the sentence
MAX_UTTERANCE_S = 12.0  # a sentence is cut here even without a pause
SPEECH_RMS = 0.01       # a chunk louder than this counts as speech
PREROLL_S = 0.3         # audio kept from before speech starts, so the first word isn't clipped


class SentenceBuffer:
    """Collects audio into the current sentence and says when there is something to transcribe."""

    def __init__(self):
        self._audio = np.zeros(0, dtype=np.float32)
        self._speech_end = 0        # index just past the last loud sample; 0 means no speech yet
        self._transcribed_end = 0   # value of _speech_end at the last transcription
        self._preroll = int(PREROLL_S * SAMPLE_RATE)

    def add(self, pcm: bytes) -> None:
        chunk = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
        if not len(chunk):
            return
        self._audio = np.concatenate((self._audio, chunk))
        if float(np.sqrt(np.mean(chunk**2))) >= SPEECH_RMS:
            self._speech_end = len(self._audio)
        elif not self._speech_end:
            self._audio = self._audio[-self._preroll :]

    def take(self, flush: bool) -> tuple[np.ndarray | None, bool]:
        """Return (audio to transcribe or None, whether the sentence is over).

        The audio is None when nothing was said since the last call, in which case the
        last text still stands.
        """
        if not self._speech_end:
            return None, False
        silence_s = (len(self._audio) - self._speech_end) / SAMPLE_RATE
        over = flush or silence_s >= SILENCE_S or len(self._audio) >= MAX_UTTERANCE_S * SAMPLE_RATE
        changed = self._speech_end != self._transcribed_end
        self._transcribed_end = self._speech_end
        # Trailing silence is left out; models tend to invent words for it
        spoken = self._audio[: self._speech_end + self._preroll] if changed else None
        if over:
            self._audio = np.zeros(0, dtype=np.float32)
            self._speech_end = self._transcribed_end = 0
        return spoken, over


class WhisperProvider(Provider):
    name = "whisper"
    runs = "on device"

    def __init__(self):
        self._model_name = os.environ.get("WHISPER_MODEL", "tiny.en")
        self._model = None

    async def prepare(self) -> None:
        try:
            from faster_whisper import WhisperModel
        except ImportError as e:
            raise ProviderError("faster-whisper is not installed; see the README") from e
        # Downloads the model on first use
        self._model = await asyncio.to_thread(
            WhisperModel, self._model_name, device="auto", compute_type="int8", cpu_threads=os.cpu_count() or 4
        )
        self.name = f"whisper ({self._model_name})"

    def _recognise(self, audio: np.ndarray) -> str:
        segments, _ = self._model.transcribe(
            audio,
            language="en",
            beam_size=1,
            # No retries at higher temperatures: they can take seconds on a clipped word
            temperature=0.0,
            without_timestamps=True,
            # Whisper invents text for silence unless non-speech is filtered out
            vad_filter=True,
            condition_on_previous_text=False,
        )
        return " ".join(segment.text.strip() for segment in segments).strip()

    async def transcribe(self, pcm: bytes) -> list[Event]:
        buffer = SentenceBuffer()
        events: list[Event] = []
        clock = Clock()
        finished: list[str] = []
        current = ""
        streaming = True

        async def poll(flush: bool) -> None:
            nonlocal current
            audio, over = buffer.take(flush)
            if audio is not None:
                # The model blocks, so it runs in a worker thread while audio keeps arriving
                current = await asyncio.to_thread(self._recognise, audio)
            if (audio is not None or over) and current:
                events.append(Event(clock.now(), " ".join(finished + [current]), over))
            if over:
                if current:
                    finished.append(current)
                current = ""

        async def captions() -> None:
            while streaming:
                await asyncio.sleep(INTERVAL_S)
                await poll(flush=False)

        async def send(chunk: bytes) -> None:
            buffer.add(chunk)

        task = asyncio.create_task(captions())
        await stream_realtime(send, pcm, clock)
        streaming = False
        await task
        await poll(flush=True)
        return events
