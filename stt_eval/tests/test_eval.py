import asyncio
import json

import numpy as np
import pytest

from arcs_eval import report, testset
from arcs_eval.audio import read_wav, rms, write_wav
from arcs_eval.metrics import SAMPLE_RATE, normalize, speech_bounds, summarize, word_errors
from arcs_eval.providers import Event, create
from arcs_eval.providers import base as provider_base
from arcs_eval.run import run, score

# ---------- word error rate ----------


def test_identical_text_has_no_errors():
    assert word_errors("the cat sat", "the cat sat").wer == 0


def test_capitals_and_punctuation_are_not_errors():
    assert word_errors("Hello, world. It's fine!", "hello world it's fine").wer == 0


def test_small_numbers_match_their_words():
    assert normalize("chapter 3") == ["chapter", "three"]


def test_each_kind_of_error_is_counted():
    errors = word_errors("the quick brown fox", "the quack brown fox jumps")
    assert (errors.substitutions, errors.deletions, errors.insertions) == (1, 0, 1)
    assert errors.wer == pytest.approx(2 / 4)
    assert word_errors("the quick brown fox", "the fox").deletions == 2


def test_nothing_recognised_is_all_deletions():
    errors = word_errors("one two three", "")
    assert errors.deletions == 3 and errors.wer == 1


def test_extra_words_can_push_the_rate_past_one():
    assert word_errors("yes", "yes it really is").wer == 3


# ---------- speech bounds and summaries ----------


def _speech(seconds: float, seed: int = 0) -> np.ndarray:
    """Noise that swells and fades like syllables: enough to stand in for a voice."""
    rng = np.random.default_rng(seed)
    t = np.arange(int(seconds * SAMPLE_RATE)) / SAMPLE_RATE
    return (rng.standard_normal(len(t)) * 0.1 * (0.6 + 0.4 * np.sin(2 * np.pi * 4 * t))).astype(np.float32)


def test_speech_bounds_find_where_the_talking_is():
    audio = np.concatenate([np.zeros(SAMPLE_RATE, dtype=np.float32), _speech(2), np.zeros(SAMPLE_RATE // 2, dtype=np.float32)])
    start, end = speech_bounds(audio)
    assert start == pytest.approx(1.0, abs=0.03)
    assert end == pytest.approx(3.0, abs=0.03)


def test_summary_gives_average_and_spread():
    summary = summarize([100.0, 200.0, 300.0])
    assert (summary.n, summary.mean, summary.median, summary.low, summary.high) == (3, 200, 200, 100, 300)
    assert summary.std == pytest.approx(100)
    assert summarize([]) is None


# ---------- scoring ----------

CLIP = {"id": "a_clean", "condition": "clean", "speaker": "a", "reference": "this is a test",
        "speech_start_s": 0.5, "speech_end_s": 2.5, "duration_s": 2.8}


def test_latency_is_measured_from_the_speech_not_the_start_of_the_clip():
    result = score(CLIP, [Event(1.1, "this is", False), Event(2.9, "this is a test", True)])
    assert result["first_caption_ms"] == pytest.approx(600)
    assert result["final_ms"] == pytest.approx(400)
    assert result["wer"] == 0


def test_a_clip_with_no_caption_scores_as_all_missed():
    result = score(CLIP, [])
    assert result["wer"] == 1 and result["first_caption_ms"] is None and result["final_ms"] is None


# ---------- the whole thing, with a provider that needs no network ----------


@pytest.fixture
def recordings(tmp_path):
    """Twelve short recordings by twelve 'speakers', each with a transcript."""
    folder = tmp_path / "recordings"
    for i in range(12):
        silence = np.zeros(SAMPLE_RATE // 4, dtype=np.float32)
        write_wav(folder / f"spk{i}_one.wav", np.concatenate([silence, _speech(5.2, i), silence]))
        (folder / f"spk{i}_one.txt").write_text("this is a test", encoding="utf-8")
    return folder


def test_test_set_has_every_clip_in_three_conditions(recordings, tmp_path):
    out = tmp_path / "testset"
    clips = testset.build(testset.folder_sources(recordings), out, speakers=4, per_speaker=1, seed=1,
                          noise_file=None, origin="test")
    assert len(clips) == 12
    assert {c["condition"] for c in clips} == {"clean", "quiet", "noise"}
    assert len({c["speaker"] for c in clips}) == 4

    by_id = {c["id"]: c for c in clips}
    name = clips[0]["id"].rsplit("_", 1)[0]
    clean, quiet, noise = (read_wav(out / by_id[f"{name}_{c}"]["file"]) for c in ("clean", "quiet", "noise"))
    spoken = slice(int(0.5 * SAMPLE_RATE), int(by_id[f"{name}_clean"]["speech_end_s"] * SAMPLE_RATE))
    assert 20 * np.log10(rms(clean[spoken]) / rms(quiet[spoken])) == pytest.approx(20, abs=0.5)
    # The background is 10 dB below the speech, and it is there before the speech starts
    assert 20 * np.log10(rms(clean[spoken]) / rms(noise[spoken] - clean[spoken])) == pytest.approx(10, abs=0.7)
    assert rms(noise[: SAMPLE_RATE // 4]) > 0.001 and rms(clean[: SAMPLE_RATE // 4]) == 0
    assert by_id[f"{name}_clean"]["speech_start_s"] == 0.5


def test_the_same_seed_builds_the_same_test_set(recordings, tmp_path):
    def build(name):
        clips = testset.build(testset.folder_sources(recordings), tmp_path / name, speakers=4, per_speaker=1,
                              seed=7, noise_file=None, origin="test")
        return [c["id"] for c in clips], (tmp_path / name / clips[2]["file"]).read_bytes()

    assert build("one") == build("two")


def test_harness_measures_every_clip_and_can_be_resumed(recordings, tmp_path, monkeypatch):
    # No need to wait for real time to pass in a test
    monkeypatch.setattr(provider_base, "CHUNK_MS", 100)

    async def instant(seconds):
        pass

    monkeypatch.setattr(provider_base.asyncio, "sleep", instant)
    out_dir = tmp_path / "testset"
    testset.build(testset.folder_sources(recordings), out_dir, speakers=2, per_speaker=1, seed=1,
                  noise_file=None, origin="test")
    raw = tmp_path / "results" / "raw.jsonl"

    asyncio.run(run([create("fake")], out_dir, 2, raw))
    rows = [json.loads(line) for line in raw.read_text(encoding="utf-8").splitlines()]
    assert len(rows) == 2 * 6
    assert all(row["wer"] == 0 and row["hypothesis"] == "this is a test" for row in rows)

    # Running again adds nothing; asking for one more run adds only that run
    asyncio.run(run([create("fake")], out_dir, 2, raw))
    assert len(raw.read_text(encoding="utf-8").splitlines()) == 12
    asyncio.run(run([create("fake")], out_dir, 3, raw))
    assert len(raw.read_text(encoding="utf-8").splitlines()) == 18


def test_report_averages_by_provider_and_condition(tmp_path):
    raw = tmp_path / "raw.jsonl"
    rows = []
    for run_no, (first, errors) in enumerate([(400, 0), (600, 1)], 1):
        rows.append({"provider": "p", "runs": "cloud", "clip": "a_clean", "condition": "clean", "speaker": "a",
                     "run": run_no, "wer": errors / 4, "substitutions": errors, "deletions": 0, "insertions": 0,
                     "reference_words": 4, "first_caption_ms": first, "final_ms": 300})
    rows.append({"provider": "p", "runs": "cloud", "clip": "a_noise", "condition": "noise", "speaker": "a",
                 "run": 1, "error": "connection refused"})
    raw.write_text("\n".join(json.dumps(r) for r in rows), encoding="utf-8")

    table = {row["condition"]: row for row in report.summarise(report.load(raw), display_overhead_ms=50)}
    clean = table["clean"]
    assert clean["wer"].mean == pytest.approx(0.125)
    assert clean["first_caption_ms"].mean == 500 and clean["first_caption_ms"].std == pytest.approx(141.42, abs=0.01)
    assert clean["end_to_end_ms"].mean == 550 and clean["within_target"] == 1
    assert table["noise"]["failed"] == 1 and table["noise"]["measurements"] == 0
    assert table["all"]["measurements"] == 2 and table["all"]["failed"] == 1

    markdown = report.report(raw, 50).read_text(encoding="utf-8")
    assert "| p | cloud | 12.5 ± 17.7 | 500 ± 141 |" in markdown
    assert raw.with_name("summary.csv").exists()


# ---------- Whisper's streaming (no model needed) ----------


def _pcm(audio: np.ndarray) -> bytes:
    return (audio * 32767).astype("<i2").tobytes()


def test_sentence_buffer_gives_interim_audio_then_ends_on_a_pause():
    from arcs_eval.providers.whisper import SentenceBuffer

    buffer = SentenceBuffer()
    buffer.add(_pcm(np.zeros(SAMPLE_RATE, dtype=np.float32)))
    assert buffer.take(False) == (None, False)  # nothing said yet

    buffer.add(_pcm(_speech(1.0)))
    audio, over = buffer.take(False)
    # One second of speech plus the 0.3 s kept from before it
    assert len(audio) == pytest.approx(1.3 * SAMPLE_RATE, abs=10) and not over
    assert buffer.take(False) == (None, False)  # nothing new since

    buffer.add(_pcm(np.zeros(int(0.8 * SAMPLE_RATE), dtype=np.float32)))
    assert buffer.take(False) == (None, True)   # the pause ends the sentence; the last text stands
    assert buffer.take(True) == (None, False)   # and the next one starts empty


def test_whisper_provider_reports_a_final_caption(monkeypatch):
    from arcs_eval.providers.whisper import WhisperProvider

    async def instant(seconds):
        pass

    monkeypatch.setattr(provider_base.asyncio, "sleep", instant)
    provider = WhisperProvider()
    monkeypatch.setattr(provider, "_recognise", lambda audio: "hello there")
    events = asyncio.run(provider.transcribe(_pcm(_speech(1.0))))
    assert events[-1].text == "hello there" and events[-1].final
