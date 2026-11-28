"""Release-notes regression check, Atomic Engineering, 2026-10-24.
Run: python3 -m unittest discover -s scripts -p test_ios_release_notes.py
"""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("ios_release_notes", Path(__file__).with_name("ios-release-notes.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ReleaseNotesTests(unittest.TestCase):
    def test_canonical_content_and_testflight_text(self):
        entry = module.release_notes()
        text = module.testflight_text(entry)
        self.assertIn(entry["version"], text)
        for group in module.GROUPS:
            for item in entry.get(group, []):
                self.assertIn(item, text)

    def test_missing_empty_duplicate_and_invalid_notes_fail_build(self):
        real = module.release_notes()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            notes_file = root / "src/lib/release-notes.json"
            notes_file.parent.mkdir(parents=True)
            (root / "package.json").write_text(json.dumps({"version": real["version"]}))
            for entries in ([], [{"version": real["version"]}], [real, real],
                            [{"version": real["version"], "added": [" "]}],
                            [{"version": real["version"], "fixed": "not a list"}]):
                with self.subTest(entries=entries):
                    notes_file.write_text(json.dumps(entries))
                    with self.assertRaises(ValueError):
                        module.release_notes(root)


if __name__ == "__main__":
    unittest.main()
