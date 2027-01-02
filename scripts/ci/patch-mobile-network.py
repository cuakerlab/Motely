#!/usr/bin/env python3
"""Allow the mobile shells to reach a user-chosen http or https server.

Android blocks cleartext and iOS App Transport Security blocks arbitrary HTTP
unless the generated projects say otherwise. The script is safe to re-run.
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANDROID_MANIFEST = (
    ROOT
    / "apps/client/src-tauri/gen/android/app/src/main/AndroidManifest.xml"
)
IOS_PLISTS = [
    ROOT / "apps/client/src-tauri/gen/apple/motely-client_iOS/Info.plist",
    ROOT / "apps/client/src-tauri/gen/apple/motely_iOS/Info.plist",
]


def patch_android(path: Path) -> None:
    if not path.is_file():
        print(f"android manifest not present, skip: {path}")
        return
    text = path.read_text(encoding="utf-8")
    if "usesCleartextTraffic" not in text:
        needle = "<application"
        if needle not in text:
            raise SystemExit(f"no <application> tag in {path}")
        text = text.replace(needle, '<application android:usesCleartextTraffic="true"', 1)
        path.write_text(text, encoding="utf-8")
        print(f"enabled cleartext in {path}")
    else:
        print("android manifest already mentions cleartext")

    gradle = path.parents[2] / "build.gradle.kts"
    if not gradle.is_file():
        return
    gtext = gradle.read_text(encoding="utf-8")
    gtext2 = gtext.replace(
        'manifestPlaceholders["usesCleartextTraffic"] = "false"',
        'manifestPlaceholders["usesCleartextTraffic"] = "true"',
        1,
    )
    if gtext2 != gtext:
        gradle.write_text(gtext2, encoding="utf-8")
        print(f"release cleartext enabled in {gradle}")


def patch_plist(path: Path) -> None:
    if not path.is_file():
        return
    text = path.read_text(encoding="utf-8")
    if "NSAppTransportSecurity" in text and "NSLocalNetworkUsageDescription" in text:
        print(f"ios transport policy already present in {path}")
        return
    insert = """\t<key>NSAppTransportSecurity</key>
\t<dict>
\t\t<key>NSAllowsArbitraryLoads</key>
\t\t<true/>
\t\t<key>NSAllowsLocalNetworking</key>
\t\t<true/>
\t</dict>
\t<key>NSLocalNetworkUsageDescription</key>
\t<string>Motely 需要连接你自己部署的笔记服务器，包括局域网里的 HTTP 地址。</string>
"""
    token = "</dict>\n</plist>"
    if token not in text:
        raise SystemExit(f"unrecognized Info.plist layout: {path}")
    path.write_text(text.replace(token, insert + token, 1), encoding="utf-8")
    print(f"patched {path}")


def main() -> int:
    patch_android(ANDROID_MANIFEST)
    found_plist = False
    for plist in IOS_PLISTS:
        if plist.is_file():
            found_plist = True
            patch_plist(plist)
    apple = ROOT / "apps/client/src-tauri/gen/apple"
    if apple.is_dir() and not found_plist:
        for plist in apple.rglob("Info.plist"):
            if "build" in plist.parts:
                continue
            patch_plist(plist)
            found_plist = True
    if not found_plist:
        print("ios Info.plist not present, skip")
    return 0


if __name__ == "__main__":
    sys.exit(main())
