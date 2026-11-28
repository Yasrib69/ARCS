"""Command line for the speech-to-text comparison. Run `python -m arcs_eval --help`."""

import argparse
import asyncio
import os
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent


def load_env(path: Path) -> None:
    """Read KEY=VALUE lines from stt_eval/.env, where API keys are kept out of git."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        key, separator, value = line.strip().partition("=")
        if separator and not key.startswith("#"):
            os.environ.setdefault(key.strip(), value.strip().strip("\"'"))


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m arcs_eval", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    def common(command: argparse.ArgumentParser) -> None:
        command.add_argument("--testset", type=Path, default=HERE / "testset", help="folder holding manifest.json")
        command.add_argument("--out", type=Path, default=HERE / "results" / "raw.jsonl", help="file the measurements are added to")

    build = commands.add_parser("build-testset", help="make the audio test set")
    build.add_argument("--testset", type=Path, default=HERE / "testset")
    where = build.add_mutually_exclusive_group(required=True)
    where.add_argument("--download", action="store_true", help="download Mini LibriSpeech (about 126 MB) and use it")
    where.add_argument("--librispeech", type=Path, help="an unpacked LibriSpeech folder (the one holding SPEAKERS.TXT)")
    where.add_argument("--from-dir", type=Path, help="a folder of your own recordings: name.wav with name.txt")
    build.add_argument("--speakers", type=int, default=8, help="how many different voices (default 8)")
    build.add_argument("--clips-per-speaker", type=int, default=1)
    build.add_argument("--seed", type=int, default=2026, help="the same seed always picks the same clips")
    build.add_argument("--noise-file", type=Path, help="a classroom recording (WAV) to use as the background noise")

    run = commands.add_parser("run", help="measure the providers that are driven from Python")
    common(run)
    run.add_argument("--providers", nargs="+", default=["deepgram", "assemblyai", "whisper"],
                     choices=["deepgram", "assemblyai", "whisper", "fake"])
    run.add_argument("--runs", type=int, default=5, help="how many times every clip is measured (default 5)")
    run.add_argument("--limit", type=int, help="only the first N clips, for a quick trial")

    web = commands.add_parser("webspeech", help="measure the browser's Web Speech API")
    common(web)
    web.add_argument("--runs", type=int, default=5)
    web.add_argument("--limit", type=int)
    web.add_argument("--port", type=int, default=8765)

    report = commands.add_parser("report", help="write the summary tables from the measurements")
    report.add_argument("--out", type=Path, default=HERE / "results" / "raw.jsonl")
    report.add_argument("--display-overhead-ms", type=float, default=35.0,
                        help="time ARCS needs to draw a caption once it has the text (default 35, two screen frames)")

    args = parser.parse_args()
    load_env(HERE / ".env")

    if args.command == "build-testset":
        from . import testset

        if args.from_dir:
            sources, origin = testset.folder_sources(args.from_dir), "recorded by the author"
        else:
            root = args.librispeech or testset.download_librispeech(HERE / ".cache")
            sources, origin = testset.librispeech_sources(root), "Mini LibriSpeech dev-clean-2 (CC BY 4.0)"
        clips = testset.build(sources, args.testset, speakers=args.speakers, per_speaker=args.clips_per_speaker,
                              seed=args.seed, noise_file=args.noise_file, origin=origin)
        print(f"Wrote {len(clips)} clips to {args.testset}")

    elif args.command == "run":
        from .providers import ProviderError, create
        from .run import run as run_harness

        providers = []
        for name in args.providers:
            try:
                providers.append(create(name))
            except ProviderError as e:
                print(f"Skipping {name}: {e}")
        if not providers:
            raise SystemExit("No provider can be used. Put the API keys in stt_eval/.env (see the README).")
        try:
            asyncio.run(run_harness(providers, args.testset, args.runs, args.out, args.limit))
        except ProviderError as e:
            raise SystemExit(str(e)) from e

    elif args.command == "webspeech":
        from .webspeech import serve

        serve(args.testset, args.runs, args.out, args.port, args.limit)

    elif args.command == "report":
        from .report import report as write_report

        print(f"Wrote {write_report(args.out, args.display_overhead_ms)}")


if __name__ == "__main__":
    main()
