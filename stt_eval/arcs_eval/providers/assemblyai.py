"""AssemblyAI's Universal-Streaming API (cloud)."""

import asyncio
import json
import os
from urllib.parse import urlencode

from ..metrics import SAMPLE_RATE
from .base import Clock, Event, Provider, ProviderError, stream_realtime


class AssemblyAIProvider(Provider):
    name = "assemblyai"
    runs = "cloud"

    def __init__(self):
        self._key = os.environ.get("ASSEMBLYAI_API_KEY", "")
        if not self._key:
            raise ProviderError("ASSEMBLYAI_API_KEY is not set")
        query = urlencode({"sample_rate": SAMPLE_RATE, "encoding": "pcm_s16le", "format_turns": "false"})
        self._url = f"wss://streaming.assemblyai.com/v3/ws?{query}"

    async def transcribe(self, pcm: bytes) -> list[Event]:
        import websockets

        events: list[Event] = []
        clock = Clock()
        try:
            socket = await websockets.connect(self._url, additional_headers={"Authorization": self._key})
        except Exception as e:
            raise ProviderError(f"Could not connect to AssemblyAI: {e}") from e

        async def read() -> None:
            # Speech arrives as "turns"; a turn keeps growing until AssemblyAI decides it has ended
            finished: dict[int, str] = {}
            async for raw in socket:
                message = json.loads(raw)
                if message.get("type") == "Termination":
                    return
                if message.get("type") != "Turn":
                    continue
                text = (message.get("transcript") or "").strip()
                final = bool(message.get("end_of_turn"))
                order = message.get("turn_order", len(finished))
                earlier = [finished[k] for k in sorted(finished) if k != order]
                if final and text:
                    finished[order] = text
                so_far = " ".join(earlier + [text]).strip()
                if so_far:
                    events.append(Event(clock.now(), so_far, final))

        reader = asyncio.create_task(read())
        try:
            await stream_realtime(socket.send, pcm, clock)
            await socket.send(json.dumps({"type": "Terminate"}))
            await asyncio.wait_for(reader, timeout=10)
        except TimeoutError:
            reader.cancel()
        finally:
            await socket.close()
        return events
