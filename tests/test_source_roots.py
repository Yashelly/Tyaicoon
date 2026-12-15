# SPDX-License-Identifier: GPL-3.0-or-later
import json
import os
import tempfile
import unittest
from pathlib import Path

from harness.context import BuildContext, digest

URL = "https://example.org/tile.las"


def seed(root, key, body=b"points"):
    (root / key).write_bytes(body)
    receipts = root / ".receipts"
    receipts.mkdir(parents=True, exist_ok=True)
    (receipts / (key + ".json")).write_text(
        json.dumps(
            {
                "url": URL,
                "request_body_sha256": None,
                "key": key,
                "bytes": len(body),
                "sha256": digest(root / key),
            }
        )
    )


def snapshot(root):
    return sorted((str(p.relative_to(root)), p.stat().st_mtime_ns) for p in root.rglob("*"))


class SourceRootTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        base = Path(self.temp.name)
        self.shared, self.own = base / "shared", base / "own"
        self.shared.mkdir()
        seed(self.shared, "tile.las")
        self.before = snapshot(self.shared)

    def tearDown(self):
        self.temp.cleanup()

    def context(self, roots):
        return BuildContext({"bbox": [0, 0, 1, 1]}, self.own, offline=True, roots=roots)

    def test_a_missing_source_is_read_from_the_root_without_writing_it(self):
        context = self.context([self.shared])
        self.assertTrue(context.holds("tile.las"))
        self.assertEqual(context.fetch("tile.las", URL), (self.shared / "tile.las").resolve())
        self.assertEqual(context.records["tile.las"]["sha256"], digest(self.shared / "tile.las"))
        self.assertEqual(snapshot(self.shared), self.before)
        self.assertFalse((self.own / "tile.las").exists())

    def test_without_the_root_the_source_is_missing(self):
        context = self.context([])
        self.assertFalse(context.holds("tile.las"))
        with self.assertRaises(FileNotFoundError):
            context.fetch("tile.las", URL)

    def test_a_link_is_followed_only_into_a_declared_root(self):
        self.own.mkdir()
        os.symlink(self.shared / "tile.las", self.own / "tile.las")
        with self.assertRaisesRegex(ValueError, "source root"):
            self.context([]).fetch("tile.las", URL)
        self.assertEqual(
            self.context([self.shared]).fetch("tile.las", URL), (self.shared / "tile.las").resolve()
        )
        self.assertEqual(snapshot(self.shared), self.before)

    def test_the_root_receipt_is_checked(self):
        (self.shared / "tile.las").write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Checksum"):
            self.context([self.shared]).fetch("tile.las", URL)
        with self.assertRaisesRegex(ValueError, "different request"):
            seed(self.shared, "tile.las")
            self.context([self.shared]).fetch("tile.las", "https://example.org/other.las")

    def test_the_own_cache_comes_first(self):
        self.own.mkdir()
        seed(self.own, "tile.las", b"own copy")
        self.assertEqual(
            self.context([self.shared]).fetch("tile.las", URL), (self.own / "tile.las").resolve()
        )


if __name__ == "__main__":
    unittest.main()
