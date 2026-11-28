"""Deepgram's live streaming API (cloud)."""

import asyncio
import json
import os
from urllib.parse import urlencode

from ..metrics import SAMPLE_RATE
from .base import Clock, Event, Provider, ProviderError, stream_realtime


class DeepgramProvider(Provider):
    name = "deepgram"
    runs = "cloud"

    def __init__(self):
        self._key = os.environ.get("DEEPGRAM_API_KEY", "")
        if not self._key:
            raise ProviderError("DEEPGRAM_API_KEY is not set")
        query = urlencode({
            "model": os.environ.get("DEEPGRAM_MODEL", "nova-3"),
            "language": "en",
            "encoding": "linear16",
            "sample_rate": SAMPLE_RATE,
            "channels": 1,
            "interim_results": "true",
            # Milliseconds of silence after which Deepgram ends the utterance (the ARCS setting)
            "endpointing": 300,
        })
        self._url = f"wss://api.deepgram.com/v1/listen?{query}"

    async def transcribe(self, pcm: bytes) -> list[Event]:
        import websockets

        events: list[Event] = []
        clock = Clock()
        try:
            socket = await websockets.connect(self._url, additional_headers={"Authorization": f"Token {self._key}"})
        except Exception as e:
            raise ProviderError(f"Could not connect to Deepgram: {e}") from e

        async def read() -> None:
            # Deepgram finalizes speech piece by piece; these are the finished pieces
            parts: list[str] = []
            async for raw in socket:
                message = json.loads(raw)
                if message.get("type") != "Results":
                    continue
                text = message["channel"]["alternatives"][0]["transcript"].strip()
                final = bool(message.get("is_final"))
                if final and text:
                    parts.append(text)
                so_far = " ".join(parts if final else parts + [text]).strip()
                if so_far:
                    events.append(Event(clock.now(), so_far, final))

        reader = asyncio.create_task(read())
        try:
            await stream_realtime(socket.send, pcm, clock)
            # Asks Deepgram to return what it has left and then hang up
            await socket.send(json.dumps({"type": "CloseStream"}))
            await asyncio.wait_for(reader, timeout=10)
        except TimeoutError:
            reader.cancel()
        finally:
            await socket.close()
        return events
