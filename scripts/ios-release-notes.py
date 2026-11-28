#!/usr/bin/env python3
"""iOS release notes, Atomic Engineering, 2026-10-24.
Generate bundled notes and TestFlight text from the desktop's canonical JSON.
Usage: python3 scripts/ios-release-notes.py OUTPUT_DIRECTORY
Xcode runs this for every app build; nothing here publishes a release.
"""
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
GROUPS = ("added", "improved", "changed", "fixed")


def release_notes(root=ROOT):
    version = json.loads((root / "package.json").read_text())["version"]
    entries = json.loads((root / "src/lib/release-notes.json").read_text())
    matches = [entry for entry in entries if entry.get("version") == version]
    if len(matches) != 1:
        raise ValueError(f"Expected exactly one release-notes entry for {version}")
    entry = matches[0]
    for group in GROUPS:
        items = entry.get(group, [])
        if not isinstance(items, list) or any(not isinstance(item, str) or not item.strip() for item in items):
            raise ValueError(f"Invalid {group} notes for {version}")
    if not any(entry.get(group) for group in GROUPS):
        raise ValueError(f"Release notes for {version} must not be empty")
    return {key: entry[key] for key in ("version", *GROUPS) if key in entry}


def testflight_text(entry):
    sections = [f"Atomic {entry['version']}"]
    for group in GROUPS:
        if entry.get(group):
            sections.append(group.capitalize() + "\n" + "\n".join(f"- {item}" for item in entry[group]))
    return "\n\n".join(sections) + "\n"


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: ios-release-notes.py OUTPUT_DIRECTORY")
    notes = release_notes()
    output = Path(sys.argv[1])
    output.mkdir(parents=True, exist_ok=True)
    (output / "AtomicReleaseNotes.json").write_text(json.dumps(notes, ensure_ascii=False, indent=2) + "\n")
    (output / "release_notes.txt").write_text(testflight_text(notes))
