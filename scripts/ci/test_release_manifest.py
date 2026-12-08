#!/usr/bin/env python3
"""Tests for desktop updater artifact collection and latest.json assembly."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
COLLECT = ROOT / "scripts" / "ci" / "collect-desktop-artifacts.py"
ASSEMBLE = ROOT / "scripts" / "ci" / "assemble-latest-json.py"


def run(script: Path, args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(script), *args],
        check=False,
        capture_output=True,
        text=True,
    )


class ReleaseManifestTests(unittest.TestCase):
    def test_collect_prefers_nsis_zip_and_writes_fragment(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bundle = Path(tmp) / "bundle"
            nsis = bundle / "nsis"
            nsis.mkdir(parents=True)
            (nsis / "Motely_1.0.0_x64-setup.exe").write_bytes(b"exe")
            (nsis / "Motely_1.0.0_x64-setup.nsis.zip").write_bytes(b"zip-bytes")
            (nsis / "Motely_1.0.0_x64-setup.nsis.zip.sig").write_text("SIGNS\n", encoding="utf-8")
            msi = bundle / "msi"
            msi.mkdir()
            (msi / "Motely_1.0.0_x64_en-US.msi").write_bytes(b"msi")
            (msi / "Motely_1.0.0_x64_en-US.msi.zip").write_bytes(b"msi-zip")
            (msi / "Motely_1.0.0_x64_en-US.msi.zip.sig").write_text("OTHER\n", encoding="utf-8")
            out = Path(tmp) / "dist"
            result = run(
                COLLECT,
                [
                    "--bundle-dir",
                    str(bundle),
                    "--platform",
                    "windows-x86_64",
                    "--arch-label",
                    "windows-x64",
                    "--version",
                    "1.2.3",
                    "--base-url",
                    "https://github.com/cuakerlab/Motely/releases/download/v1.2.3",
                    "--out-dir",
                    str(out),
                    "--require-sig",
                    "1",
                ],
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            fragment = json.loads((out / "updater-windows-x86_64.json").read_text(encoding="utf-8"))
            self.assertEqual(fragment["windows-x86_64"]["signature"], "SIGNS")
            self.assertTrue(fragment["windows-x86_64"]["url"].endswith("motely-client-1.2.3-windows-x64.nsis.zip"))
            self.assertTrue((out / "motely-client-1.2.3-windows-x64-setup.exe").is_file())
            self.assertTrue((out / "motely-client-1.2.3-windows-x64.msi").is_file())
            self.assertEqual((out / "updater-status-windows-x86_64.txt").read_text(encoding="utf-8").strip(), "signed")

    def test_missing_signature_fails_only_when_required(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bundle = Path(tmp) / "bundle" / "dmg"
            bundle.mkdir(parents=True)
            (bundle / "Motely_1.0.0_aarch64.dmg").write_bytes(b"dmg")
            out = Path(tmp) / "dist"
            skipped = run(
                COLLECT,
                [
                    "--bundle-dir",
                    str(bundle.parent),
                    "--platform",
                    "darwin-aarch64",
                    "--arch-label",
                    "macos-arm64",
                    "--version",
                    "1.0.0",
                    "--base-url",
                    "https://example.invalid/releases/download/v1.0.0",
                    "--out-dir",
                    str(out),
                    "--require-sig",
                    "0",
                ],
            )
            self.assertEqual(skipped.returncode, 0, skipped.stderr)
            self.assertFalse((out / "latest.json").exists())
            required = run(
                COLLECT,
                [
                    "--bundle-dir",
                    str(bundle.parent),
                    "--platform",
                    "darwin-aarch64",
                    "--arch-label",
                    "macos-arm64",
                    "--version",
                    "1.0.0",
                    "--base-url",
                    "https://example.invalid/releases/download/v1.0.0",
                    "--out-dir",
                    str(out),
                    "--require-sig",
                    "1",
                ],
            )
            self.assertNotEqual(required.returncode, 0)

    def test_assemble_merges_platforms_and_reports_gaps(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            dist = Path(tmp)
            (dist / "updater-darwin-aarch64.json").write_text(
                json.dumps({"darwin-aarch64": {"signature": "abc", "url": "https://example.invalid/a"}}),
                encoding="utf-8",
            )
            (dist / "updater-status-darwin-aarch64.txt").write_text("signed\n", encoding="utf-8")
            (dist / "updater-status-windows-x86_64.txt").write_text("skipped\n", encoding="utf-8")
            result = run(ASSEMBLE, ["--dist", str(dist), "--version", "9.9.9", "--notes", "hello"])
            self.assertEqual(result.returncode, 0, result.stderr)
            manifest = json.loads((dist / "latest.json").read_text(encoding="utf-8"))
            self.assertEqual(manifest["version"], "9.9.9")
            self.assertEqual(manifest["notes"], "hello")
            self.assertEqual(set(manifest["platforms"]), {"darwin-aarch64"})
            report = (dist / "RELEASE_BUILD_REPORT.md").read_text(encoding="utf-8")
            self.assertIn("windows-x86_64", report)
            self.assertIn("skipped", report)
            self.assertFalse(list(dist.glob("updater-*.json")))


if __name__ == "__main__":
    unittest.main()
