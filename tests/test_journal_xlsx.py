import base64
import io
from pathlib import Path
import struct
import sys
import unittest
import xml.etree.ElementTree as ET
import zipfile
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

import journal_xlsx  # noqa: E402


def _make_png(width: int, height: int, rgb: tuple[int, int, int] = (16, 185, 129)) -> bytes:
    def chunk(kind: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(kind + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def _make_minimal_jpeg(width: int, height: int) -> bytes:
    sof0_payload = struct.pack(">BHHB", 8, height, width, 1) + b"\x01\x11\x00"
    return (
        b"\xff\xd8"
        b"\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
        + b"\xff\xc0"
        + struct.pack(">H", len(sof0_payload) + 2)
        + sof0_payload
        + b"\xff\xda\x00\x08\x01\x01\x00\x00\x3f\x00\x00"
        + b"\xff\xd9"
    )


class JournalXlsxTests(unittest.TestCase):
    def test_builds_valid_xlsx_with_embedded_png_and_jpeg_and_deduplicates(self):
        png_a = _make_png(800, 400, (16, 185, 129))
        jpg_b = _make_minimal_jpeg(600, 900)
        b64_png = "data:image/png;base64," + base64.b64encode(png_a).decode("ascii")
        snaps = {"shot1.png": png_a, "shot2.jpg": jpg_b}

        data, attached, skipped = journal_xlsx.build_journal_xlsx(
            headers=["Symbol", "Net P&L", "Notes"],
            rows=[
                {
                    "values": ["EURUSD", 125.5, "=SUM(A1:A2) & <note>\x07\nline 2"],
                    "images": [
                        {"filename": "shot1.png"},
                        {"filename": "shot2.jpg"},
                    ],
                },
                {
                    "values": ["GBPUSD", -40, "duplicate ref"],
                    "images": [
                        {"data_url": b64_png},
                        {"filename": "missing.png"},
                        {"filename": "../escape.png"},
                    ],
                },
            ],
            snapshot_lookup=lambda name: snaps.get(name),
            sheet_name="My:Test/Book*1",
        )

        self.assertEqual(attached, 3)
        self.assertEqual(skipped, 2)

        with zipfile.ZipFile(io.BytesIO(data), "r") as zf:
            names = set(zf.namelist())
            for expected in (
                "[Content_Types].xml",
                "_rels/.rels",
                "xl/workbook.xml",
                "xl/_rels/workbook.xml.rels",
                "xl/styles.xml",
                "xl/worksheets/sheet1.xml",
                "xl/worksheets/_rels/sheet1.xml.rels",
                "xl/drawings/drawing1.xml",
                "xl/drawings/_rels/drawing1.xml.rels",
                "xl/media/image1.png",
                "xl/media/image2.jpg",
            ):
                self.assertIn(expected, names)
            # SHA-256 dedup ensures shot1.png and identical data URL share image1.png
            self.assertNotIn("xl/media/image3.png", names)
            self.assertEqual(zf.read("xl/media/image1.png"), png_a)
            self.assertEqual(zf.read("xl/media/image2.jpg"), jpg_b)

            # Every XML part must parse cleanly
            for name in names:
                if name.endswith(".xml") or name.endswith(".rels"):
                    ET.fromstring(zf.read(name))

            wb = ET.fromstring(zf.read("xl/workbook.xml"))
            sheet = wb.find("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheets")[0]
            self.assertEqual(sheet.attrib["name"], "My Test Book 1")

            ws = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))
            ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
            # Ensure formula-like string is stored strictly as inlineStr with control char removed
            c2 = ws.find('.//s:c[@r="C2"]', ns)
            self.assertEqual(c2.attrib.get("t"), "inlineStr")
            self.assertEqual(c2.find(".//s:t", ns).text, "=SUM(A1:A2) & <note>\nline 2")
            # Numeric cell stays numeric
            b2 = ws.find('.//s:c[@r="B2"]', ns)
            self.assertIsNone(b2.attrib.get("t"))
            self.assertEqual(b2.find("s:v", ns).text, "125.5")
            # Screenshot headers added for max 2 images per row
            self.assertEqual(ws.find('.//s:c[@r="D1"]//s:t', ns).text, "Screenshot 1")
            self.assertEqual(ws.find('.//s:c[@r="E1"]//s:t', ns).text, "Screenshot 2")
            # Drawing node placed after autoFilter/pageMargins
            children = [child.tag.rsplit("}", 1)[-1] for child in ws]
            self.assertEqual(children[-2:], ["pageMargins", "drawing"])

            drw = ET.fromstring(zf.read("xl/drawings/drawing1.xml"))
            dns = {"xdr": "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"}
            anchors = drw.findall("xdr:oneCellAnchor", dns)
            self.assertEqual(len(anchors), 3)
            # First image is 800x400 (2:1) fit inside 259x148 -> 259x130 (aspect ratio preserved)
            ext0 = anchors[0].find("xdr:ext", dns)
            cx0, cy0 = int(ext0.attrib["cx"]), int(ext0.attrib["cy"])
            self.assertEqual(cx0, 259 * journal_xlsx.EMU_PER_PX)
            self.assertEqual(cy0, 130 * journal_xlsx.EMU_PER_PX)
            # Second image is 600x900 (2:3) fit inside 259x148 -> 99x148
            ext1 = anchors[1].find("xdr:ext", dns)
            self.assertEqual(int(ext1.attrib["cx"]), 99 * journal_xlsx.EMU_PER_PX)
            self.assertEqual(int(ext1.attrib["cy"]), 148 * journal_xlsx.EMU_PER_PX)

    def test_without_images_omits_drawing_parts(self):
        data, attached, skipped = journal_xlsx.build_journal_xlsx(
            headers=["Symbol", "Net P&L"],
            rows=[{"values": ["XAUUSD", 10], "images": []}],
            snapshot_lookup=lambda _: None,
        )
        self.assertEqual(attached, 0)
        self.assertEqual(skipped, 0)
        with zipfile.ZipFile(io.BytesIO(data), "r") as zf:
            names = set(zf.namelist())
            self.assertNotIn("xl/drawings/drawing1.xml", names)
            self.assertNotIn("xl/worksheets/_rels/sheet1.xml.rels", names)
            for name in names:
                if name.endswith(".xml") or name.endswith(".rels"):
                    ET.fromstring(zf.read(name))

    def test_endpoint_reads_journal_snapshot_and_sets_headers(self):
        import asyncio
        import main
        import storage
        from unittest.mock import patch
        import tempfile

        png = _make_png(320, 180)
        with tempfile.TemporaryDirectory() as td:
            snap_path = Path(td) / "abc12345.png"
            snap_path.write_bytes(png)
            req = main.JournalXlsxExportRequest(
                filename="my export.csv",
                sheet_name="Main",
                headers=["Symbol", "Notes"],
                rows=[
                    main.JournalXlsxExportRow(
                        values=["EURUSD", "Clean breakout"],
                        images=[{"filename": "abc12345.png"}],
                    )
                ],
            )
            with patch.object(storage, "get_journal_snapshot_path", return_value=snap_path):
                resp = main.export_journal_xlsx(req)
        self.assertEqual(
            resp.media_type,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        self.assertIn('filename="my-export.xlsx"', resp.headers["Content-Disposition"])
        self.assertEqual(resp.headers["X-Attached-Images"], "1")
        self.assertEqual(resp.headers["X-Skipped-Images"], "0")

        async def _read_stream() -> bytes:
            chunks = []
            async for chunk in resp.body_iterator:
                chunks.append(chunk)
            return b"".join(chunks)

        body = asyncio.run(_read_stream())
        self.assertEqual(int(resp.headers["Content-Length"]), len(body))
        with zipfile.ZipFile(io.BytesIO(body), "r") as zf:
            self.assertEqual(zf.read("xl/media/image1.png"), png)

    def test_big_data_streaming_limits_and_zip_methods(self):
        import time

        # Generate 20 distinct compressed PNGs reused across 200 image attachments + 5,000 rows x 40 cols.
        unique_pngs = {f"u{i}.png": _make_png(400, 250, (i * 10, 120, 200 - i * 5)) for i in range(20)}
        lookup_calls = 0

        def _lookup(name: str):
            nonlocal lookup_calls
            lookup_calls += 1
            return unique_pngs.get(name)

        headers = ["Symbol", "Net P&L"] + [f"Field {i}" for i in range(37)] + ["Notes"]
        long_note = "A" * 40_000
        rows = []
        for r in range(5000):
            imgs = [{"filename": f"u{(r + j) % 20}.png"} for j in range(2)] if r < 100 else []
            vals = ["EURUSD", round(r * 1.25, 2)] + [f"v{r}_{c}" for c in range(37)] + [
                long_note if r == 0 else f"Trade note {r}"
            ]
            rows.append({"values": vals, "images": imgs})

        t0 = time.perf_counter()
        tmp, attached, skipped = journal_xlsx.build_journal_xlsx_file(
            headers=headers,
            rows=rows,
            snapshot_lookup=_lookup,
            sheet_name="History",
        )
        elapsed = time.perf_counter() - t0
        try:
            self.assertEqual(attached, 200)
            self.assertEqual(skipped, 0)
            # Filename cache ensures each unique file is only read once from disk.
            self.assertEqual(lookup_calls, 20)
            # Streaming 5,000x40 + 200 images should finish well under a few seconds.
            self.assertLess(elapsed, 10.0)

            with zipfile.ZipFile(tmp, "r") as zf:
                media_infos = [info for info in zf.infolist() if info.filename.startswith("xl/media/")]
                self.assertEqual(len(media_infos), 20)
                for info in media_infos:
                    self.assertEqual(info.compress_type, zipfile.ZIP_STORED)
                sheet_info = zf.getinfo("xl/worksheets/sheet1.xml")
                self.assertEqual(sheet_info.compress_type, zipfile.ZIP_DEFLATED)

                wb = ET.fromstring(zf.read("xl/workbook.xml"))
                sheet = wb.find("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheets")[0]
                self.assertEqual(sheet.attrib["name"], "History 1")

                ws = ET.fromstring(zf.read("xl/worksheets/sheet1.xml"))
                ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
                dim = ws.find("s:dimension", ns)
                # 40 base cols + 2 screenshot cols = 42 = AP; 1 header + 5000 rows = 5001
                self.assertEqual(dim.attrib["ref"], "A1:AP5001")
                note0 = ws.find('.//s:c[@r="AN2"]//s:t', ns).text
                self.assertEqual(len(note0), journal_xlsx.MAX_CELL_TEXT_LEN)
                self.assertTrue(note0.endswith("…[truncated]"))
        finally:
            tmp.close()

    def test_rejects_oversized_image_dimensions_and_sanitizes_quotes(self):
        # Craft a tiny PNG header claiming 50000x50000 dimensions (decompression bomb).
        ihdr = struct.pack(">IIBBBBB", 50_000, 50_000, 8, 2, 0, 0, 0)
        crc = zlib.crc32(b"IHDR" + ihdr) & 0xFFFFFFFF
        bomb_png = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", len(ihdr)) + b"IHDR" + ihdr + struct.pack(">I", crc)
        data, attached, skipped = journal_xlsx.build_journal_xlsx(
            headers=["Symbol"],
            rows=[{"values": ["EURUSD"], "images": [{"filename": "bomb.png"}]}],
            snapshot_lookup=lambda _: bomb_png,
            sheet_name="'Quoted Sheet'",
        )
        self.assertEqual(attached, 0)
        self.assertEqual(skipped, 1)
        with zipfile.ZipFile(io.BytesIO(data), "r") as zf:
            wb = ET.fromstring(zf.read("xl/workbook.xml"))
            sheet = wb.find("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheets")[0]
            self.assertEqual(sheet.attrib["name"], "Quoted Sheet")
