"""The harness: streams every clip to every provider, several times, and records what came back."""

import asyncio
import json
import time
from pathlib import Path

from .audio import read_wav, to_pcm16
from .metrics import word_errors
from .providers import Event, Provider, ProviderError
from .providers.base import TRAILING_SILENCE_S


def load_manifest(testset: Path) -> list[dict]:
    path = testset / "manifest.json"
    if not path.exists():
        raise SystemExit(f"No test set at {testset}. Build one first: python -m arcs_eval build-testset --help")
    return json.loads(path.read_text(encoding="utf-8"))["clips"]


def score(clip: dict, events: list[Event]) -> dict:
    """Turn the caption updates for one clip into the measurements.

    - Word error rate compares the last caption with the reference transcript.
    - First-caption latency: from the start of speech to the first words arriving.
    - Final latency: from the end of speech to the last caption being marked final.
    """
    hypothesis = events[-1].text if events else ""
    errors = word_errors(clip["reference"], hypothesis)
    first = next((e.t for e in events if e.text), None)
    finals = [e.t for e in events if e.final]
    return {
        "hypothesis": hypothesis,
        "wer": errors.wer,
        "substitutions": errors.substitutions,
        "deletions": errors.deletions,
        "insertions": errors.insertions,
        "reference_words": errors.reference_words,
        "first_caption_ms": None if first is None else round((first - clip["speech_start_s"]) * 1000, 1),
        "final_ms": None if not finals else round((finals[-1] - clip["speech_end_s"]) * 1000, 1),
        "events": [[round(e.t, 3), e.text, e.final] for e in events],
    }


def record(clip: dict, provider: str, where: str, run: int) -> dict:
    return {
        "provider": provider, "runs": where, "clip": clip["id"], "condition": clip["condition"],
        "speaker": clip["speaker"], "run": run, "reference": clip["reference"],
    }


def done_already(out: Path) -> set[tuple[str, str, int]]:
    """What an earlier, interrupted run has already measured without an error."""
    done = set()
    if out.exists():
        for line in out.read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            if not row.get("error"):
                done.add((row["provider"], row["clip"], row["run"]))
    return done


async def run(providers: list[Provider], testset: Path, runs: int, out: Path, limit: int | None = None) -> None:
    clips = load_manifest(testset)[:limit]
    out.parent.mkdir(parents=True, exist_ok=True)
    for provider in providers:
        await provider.prepare()
    done = done_already(out)

    jobs = [
        (run_no, clip, provider)
        for run_no in range(1, runs + 1) for clip in clips for provider in providers
        if (provider.name, clip["id"], run_no) not in done
    ]
    seconds = sum(clip["duration_s"] + TRAILING_SILENCE_S for _, clip, _ in jobs)
    print(f"{len(jobs)} measurements to take, about {seconds / 60:.0f} minutes. Results go to {out}")

    started = time.perf_counter()
    with out.open("a", encoding="utf-8") as results:
        # One at a time: providers must not compete for the processor or the connection.
        # The order goes run by run, so each provider meets the same changes in network conditions.
        for n, (run_no, clip, provider) in enumerate(jobs, 1):
            row = record(clip, provider.name, provider.runs, run_no)
            pcm = to_pcm16(read_wav(testset / clip["file"]))
            try:
                row.update(score(clip, await provider.transcribe(pcm)))
            except (ProviderError, OSError, asyncio.TimeoutError) as e:
                row["error"] = str(e)
            results.write(json.dumps(row) + "\n")
            results.flush()
            outcome = row.get("error") or f"WER {row['wer']:.0%}, first caption {row['first_caption_ms']} ms"
            elapsed = time.perf_counter() - started
            print(f"[{n}/{len(jobs)} {elapsed / 60:4.1f} min] run {run_no} {clip['id']:<24} {provider.name:<18} {outcome}")
