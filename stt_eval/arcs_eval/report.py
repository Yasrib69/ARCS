"""Turns the raw measurements into the tables for the paper."""

import csv
import json
from collections import defaultdict
from pathlib import Path

from .metrics import Summary, summarize

# The requirements document asks for captions within this long of the words being spoken
TARGET_MS = 1000


def load(raw: Path) -> list[dict]:
    if not raw.exists():
        raise SystemExit(f"No results at {raw}. Run the harness first: python -m arcs_eval run --help")
    return [json.loads(line) for line in raw.read_text(encoding="utf-8").splitlines() if line.strip()]


def _corpus_wer(rows: list[dict]) -> float | None:
    words = sum(r["reference_words"] for r in rows)
    errors = sum(r["substitutions"] + r["deletions"] + r["insertions"] for r in rows)
    return errors / words if words else None


def summarise(rows: list[dict], display_overhead_ms: float) -> list[dict]:
    """One line per provider and condition, plus one per provider over all conditions."""
    groups: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for row in rows:
        groups[(row["provider"], row["condition"])].append(row)
        groups[(row["provider"], "all")].append(row)

    table = []
    for (provider, condition), group in sorted(groups.items()):
        good = [r for r in group if not r.get("error")]
        # Word error rate is worked out over each whole run, then averaged across the runs
        by_run: dict[int, list[dict]] = defaultdict(list)
        for row in good:
            by_run[row["run"]].append(row)
        wer = summarize([w for w in (_corpus_wer(run) for run in by_run.values()) if w is not None])
        first = [r["first_caption_ms"] for r in good if r["first_caption_ms"] is not None]
        final = [r["final_ms"] for r in good if r["final_ms"] is not None]
        end_to_end = [ms + display_overhead_ms for ms in first]
        table.append({
            "provider": provider,
            "runs": group[0].get("runs", ""),
            "condition": condition,
            "measurements": len(good),
            "failed": len(group) - len(good),
            "no_caption": len(good) - len(first),
            "wer": wer,
            "first_caption_ms": summarize(first),
            "final_ms": summarize(final),
            "end_to_end_ms": summarize(end_to_end),
            "within_target": sum(ms <= TARGET_MS for ms in end_to_end) / len(end_to_end) if end_to_end else None,
        })
    return table


def _ms(s: Summary | None) -> str:
    return "-" if s is None else f"{s.mean:.0f} ± {s.std:.0f}"


def _pct(s: Summary | None) -> str:
    return "-" if s is None else f"{s.mean * 100:.1f} ± {s.std * 100:.1f}"


def to_markdown(table: list[dict], display_overhead_ms: float) -> str:
    lines = [
        "# Speech-to-text provider comparison",
        "",
        "Every figure is the average ± the standard deviation. Word error rate is averaged over",
        "the runs; latencies are averaged over every clip in every run.",
        "",
        "- **WER**: word error rate, lower is better.",
        "- **First caption**: from the start of speech to the first words arriving.",
        "- **Final**: from the end of speech to the caption being marked final.",
        f"- **End to end**: first caption plus {display_overhead_ms:.0f} ms for ARCS to draw it, and the share of",
        f"  measurements inside the {TARGET_MS} ms target.",
        "",
    ]
    for condition in dict.fromkeys(["all"] + [row["condition"] for row in table]):
        rows = [row for row in table if row["condition"] == condition]
        lines += [
            f"## {'All conditions' if condition == 'all' else condition.capitalize()}",
            "",
            "| Provider | Runs | WER % | First caption ms | Final ms | End to end ms | Within target | n | Failed |",
            "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        ]
        for row in rows:
            within = "-" if row["within_target"] is None else f"{row['within_target']:.0%}"
            lines.append(
                f"| {row['provider']} | {row['runs']} | {_pct(row['wer'])} | {_ms(row['first_caption_ms'])} "
                f"| {_ms(row['final_ms'])} | {_ms(row['end_to_end_ms'])} | {within} "
                f"| {row['measurements']} | {row['failed']} |"
            )
        lines.append("")
    return "\n".join(lines)


def write_csv(table: list[dict], path: Path) -> None:
    measures = ["wer", "first_caption_ms", "final_ms", "end_to_end_ms"]
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(
            ["provider", "runs", "condition", "measurements", "failed", "no_caption", "within_target"]
            + [f"{m}_{stat}" for m in measures for stat in ("mean", "std", "median", "min", "max")]
        )
        for row in table:
            cells = [row[k] for k in ("provider", "runs", "condition", "measurements", "failed", "no_caption", "within_target")]
            for m in measures:
                s = row[m]
                cells += ["", "", "", "", ""] if s is None else [s.mean, s.std, s.median, s.low, s.high]
            writer.writerow(cells)


def report(raw: Path, display_overhead_ms: float) -> Path:
    table = summarise(load(raw), display_overhead_ms)
    markdown = raw.with_name("summary.md")
    markdown.write_text(to_markdown(table, display_overhead_ms), encoding="utf-8")
    write_csv(table, raw.with_name("summary.csv"))
    return markdown
