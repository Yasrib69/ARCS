"""A stand-in provider for checking the harness itself. It needs no key, model or network."""

from .base import Clock, Event, Provider, stream_realtime


class FakeProvider(Provider):
    """Returns fixed words: half of them once half the audio has been sent, all of them at the end."""

    name = "fake"
    runs = "nowhere"

    def __init__(self, text: str = "this is a test"):
        self._words = text.split()

    async def transcribe(self, pcm: bytes) -> list[Event]:
        events: list[Event] = []
        clock = Clock()
        sent = 0
        halfway = len(pcm) // 2

        async def send(chunk: bytes) -> None:
            nonlocal sent
            before, sent = sent, sent + len(chunk)
            if before < halfway <= sent:
                events.append(Event(clock.now(), " ".join(self._words[: len(self._words) // 2 or 1]), False))

        await stream_realtime(send, pcm, clock)
        events.append(Event(clock.now(), " ".join(self._words), True))
        return events
