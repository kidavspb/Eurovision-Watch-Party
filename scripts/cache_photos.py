#!/usr/bin/env python3
"""Download participant photos for local offline-ish use."""

import argparse
import json
import sys
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CONTEST_FILE = ROOT / "data" / "contest.json"
PHOTOS_DIR = ROOT / "web" / "photos"


def load_participants():
    with CONTEST_FILE.open("r", encoding="utf-8") as handle:
        contest = json.load(handle)
    return contest.get("participants", [])


def download(url, target, force=False):
    if target.exists() and target.stat().st_size > 0 and not force:
        return "skip"

    request = urllib.request.Request(
        url,
        headers={"User-Agent": "Mozilla/5.0 EurovisionWatchParty/1.0"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        body = response.read()
        content_type = response.headers.get("Content-Type", "")

    if not body:
        raise ValueError("empty response")
    if "image" not in content_type:
        raise ValueError(f"unexpected content type: {content_type}")

    target.write_bytes(body)
    return "downloaded"


def main():
    parser = argparse.ArgumentParser(description="Cache official participant photos locally")
    parser.add_argument("--force", action="store_true", help="overwrite existing files")
    args = parser.parse_args()

    PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
    failures = []
    for participant in load_participants():
        participant_id = participant.get("id")
        photo_url = participant.get("photo_url")
        if not participant_id or not photo_url:
            continue

        target = PHOTOS_DIR / f"{participant_id}.webp"
        try:
            status = download(photo_url, target, force=args.force)
            print(f"{status:10} {target.relative_to(ROOT)}")
        except Exception as exc:
            failures.append((participant_id, exc))
            print(f"failed     {participant_id}: {exc}", file=sys.stderr)

    if failures:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
