# SPDX-License-Identifier: GPL-3.0-or-later
import gzip
import hashlib
import tempfile
import unittest
from pathlib import Path

from harness.atlas_io import read_detail


class StoredDetail(unittest.TestCase):
    def test_compressed_copy_keeps_the_json_identity(self):
        data = b'{"a":1}'
        with tempfile.TemporaryDirectory() as folder:
            entry = {"scene": "scene.json", "sha256": hashlib.sha256(data).hexdigest()}
            (Path(folder) / entry["scene"]).write_bytes(data)
            expected = read_detail(folder, entry)
            entry["scene"] += ".gz"
            path = Path(folder) / entry["scene"]
            path.write_bytes(gzip.compress(data))
            self.assertEqual(read_detail(folder, entry), expected)
            path.write_bytes(gzip.compress(b"{}"))
            with self.assertRaisesRegex(ValueError, "checksum"):
                read_detail(folder, entry)
