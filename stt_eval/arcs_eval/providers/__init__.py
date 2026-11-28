"""The providers under test. The Web Speech API runs in a browser and is driven by webspeech.py."""

from .base import Event, Provider, ProviderError


def create(name: str) -> Provider:
    """Build a provider by name. Raises ProviderError when it cannot be used on this machine."""
    if name == "deepgram":
        from .deepgram import DeepgramProvider
        return DeepgramProvider()
    if name == "assemblyai":
        from .assemblyai import AssemblyAIProvider
        return AssemblyAIProvider()
    if name == "whisper":
        from .whisper import WhisperProvider
        return WhisperProvider()
    if name == "fake":
        from .fake import FakeProvider
        return FakeProvider()
    raise ProviderError(f"Unknown provider '{name}'")


NAMES = ["deepgram", "assemblyai", "whisper"]

__all__ = ["Event", "NAMES", "Provider", "ProviderError", "create"]
