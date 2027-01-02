#!/usr/bin/env python3
"""Merge per-platform updater fragments into Tauri's latest.json."""

from __future__ import annotations

import argparse
import datetime as dt
import json
from pathlib import Path

EXPECTED = (
    "darwin-aarch64",
    "darwin-x86_64",
    "windows-x86_64",
    "linux-x86_64",
)


def assemble(dist: Path, version: str, notes: str, expected: tuple[str, ...] = EXPECTED) -> dict:
    platforms: dict = {}
    statuses: dict[str, str] = {}
    for path in sorted(dist.glob("updater-status-*.txt")):
        key = path.name[len("updater-status-") : -len(".txt")]
        statuses[key] = path.read_text(encoding="utf-8").strip() or "unknown"
        path.unlink()
    for path in sorted(dist.glob("updater-*.json")):
        loaded = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(loaded, dict):
            platforms.update(loaded)
        path.unlink()

    lines = [
        "# Motely release build report",
        "",
        f"Version: {version}",
        "",
        "## Desktop auto-update",
        "",
    ]
    if platforms:
        manifest = {
            "version": version,
            "notes": notes,
            "pub_date": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "platforms": platforms,
        }
        (dist / "latest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        lines.append("`latest.json` is attached to this release.")
    else:
        lines.append(
            "`latest.json` was not published. Desktop auto-update stays on the manual download fallback until `TAURI_SIGNING_PRIVATE_KEY` is set."
        )
    lines.append("")
    lines.append("| Platform | Status |")
    lines.append("|---|---|")
    for key in expected:
        if key in platforms:
            state = "signed and included in latest.json"
        elif statuses.get(key) == "skipped":
            state = "installer built, updater signature skipped (no signing key)"
        elif key in statuses:
            state = statuses[key]
        else:
            state = "missing (job failed or did not upload an updater status)"
        lines.append(f"| `{key}` | {state} |")
    lines.append("")
    lines.append(
        "The public key baked into the desktop app must match this signing key. See docs/RELEASING.md."
    )
    (dist / "RELEASE_BUILD_REPORT.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return platforms


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dist", type=Path, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--notes", default="")
    args = parser.parse_args()
    notes = args.notes.strip() or f"Motely {args.version}"
    args.dist.mkdir(parents=True, exist_ok=True)
    assemble(args.dist, args.version, notes)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
