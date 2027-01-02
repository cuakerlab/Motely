#!/usr/bin/env python3
"""Copy Tauri desktop bundles into a flat dist directory and write an updater fragment.

The fragment is a one-platform slice of Tauri's latest.json. Publish merges the slices.
When --require-sig is set and no signed updater archive exists, the script exits 1.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

UPDATER_SUFFIXES = (
    ".nsis.zip",
    ".appimage.tar.gz",
    ".app.tar.gz",
    ".msi.zip",
)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def is_installer(path: Path) -> bool:
    name = path.name.lower()
    if name.endswith(".sig") or name.endswith(".sha256"):
        return False
    if name.endswith(".appimage.tar.gz") or name.endswith(".app.tar.gz"):
        return False
    if name.endswith(".nsis.zip") or name.endswith(".msi.zip"):
        return False
    return name.endswith((".dmg", ".exe", ".msi", ".deb", ".appimage"))


def updater_rank(path: Path) -> int | None:
    name = path.name.lower()
    if not name.endswith(".sig"):
        return None
    payload = name[: -len(".sig")]
    for idx, suffix in enumerate(UPDATER_SUFFIXES):
        if payload.endswith(suffix):
            return idx
    return None


def stable_name(src: Path, version: str, arch_label: str) -> str:
    name = src.name.lower()
    prefix = f"motely-client-{version}-{arch_label}"
    if name.endswith(".dmg"):
        return f"{prefix}.dmg"
    if name.endswith(".exe"):
        return f"{prefix}-setup.exe"
    if name.endswith(".msi"):
        return f"{prefix}.msi"
    if name.endswith(".deb"):
        return f"{prefix}.deb"
    if name.endswith(".appimage"):
        return f"{prefix}.AppImage"
    if name.endswith(".nsis.zip"):
        return f"{prefix}.nsis.zip"
    if name.endswith(".app.tar.gz"):
        return f"{prefix}.app.tar.gz"
    if name.endswith(".appimage.tar.gz"):
        return f"{prefix}.AppImage.tar.gz"
    if name.endswith(".msi.zip"):
        return f"{prefix}.msi.zip"
    return f"{prefix}-{src.name}"


def copy_with_checksum(src: Path, dest: Path) -> None:
    dest.write_bytes(src.read_bytes())
    (dest.parent / f"{dest.name}.sha256").write_text(
        f"{sha256_file(dest)}  {dest.name}\n", encoding="utf-8"
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--bundle-dir", type=Path, required=True)
    parser.add_argument("--platform", required=True, help="Tauri updater key, e.g. darwin-aarch64")
    parser.add_argument("--arch-label", required=True, help="Filename label, e.g. macos-arm64")
    parser.add_argument("--version", required=True)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--require-sig", choices=("0", "1"), default="0")
    args = parser.parse_args()

    bundle = args.bundle_dir
    out = args.out_dir
    out.mkdir(parents=True, exist_ok=True)
    if not bundle.is_dir():
        print(f"bundle directory missing: {bundle}", file=sys.stderr)
        return 1

    files = [p for p in bundle.rglob("*") if p.is_file()]
    installers = [p for p in files if is_installer(p)]
    if not installers:
        print(f"no installers found under {bundle}", file=sys.stderr)
        return 1
    for src in sorted(installers):
        dest = out / stable_name(src, args.version, args.arch_label)
        copy_with_checksum(src, dest)
        print(f"installer {dest.name}")

    ranked = []
    for path in files:
        rank = updater_rank(path)
        if rank is None:
            continue
        payload = path.with_name(path.name[: -len(".sig")])
        if payload.is_file():
            ranked.append((rank, payload, path))
    ranked.sort(key=lambda item: item[0])

    status_path = out / f"updater-status-{args.platform}.txt"
    if not ranked:
        status_path.write_text("skipped\n", encoding="utf-8")
        if args.require_sig == "1":
            print(
                f"updater signing key is set but no signed archive was produced for {args.platform}",
                file=sys.stderr,
            )
            return 1
        print(f"updater artifact skipped for {args.platform}", file=sys.stderr)
        return 0

    _rank, payload, sig = ranked[0]
    updater_name = stable_name(payload, args.version, args.arch_label)
    updater_dest = out / updater_name
    copy_with_checksum(payload, updater_dest)
    sig_dest = out / f"{updater_name}.sig"
    sig_dest.write_text(sig.read_text(encoding="utf-8").strip() + "\n", encoding="utf-8")
    url = args.base_url.rstrip("/") + "/" + updater_name
    fragment = {
        args.platform: {
            "signature": sig.read_text(encoding="utf-8").strip(),
            "url": url,
        }
    }
    (out / f"updater-{args.platform}.json").write_text(
        json.dumps(fragment, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    status_path.write_text("signed\n", encoding="utf-8")
    print(f"updater {args.platform} -> {updater_name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
