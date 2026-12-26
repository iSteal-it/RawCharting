from __future__ import annotations

import base64
import hashlib
import io
import math
import re
import struct
import tempfile
import zipfile
from typing import Any, BinaryIO, Callable
from xml.sax.saxutils import escape

EMU_PER_PX = 9525
IMAGE_COL_WIDTH_CHARS = 38.0
IMAGE_CELL_W_PX = 271
IMAGE_CELL_H_PX = 160
IMAGE_ROW_HEIGHT_PT = 120.0
IMAGE_MAX_W_PX = 259
IMAGE_MAX_H_PX = 148
MAX_EXCEL_ROWS = 1_048_576
MAX_EXCEL_COLS = 16_384
MAX_CELL_TEXT_LEN = 32_767
MAX_IMAGE_DIMENSION_PX = 20_000
MAX_SINGLE_IMAGE_BYTES = 12 * 1024 * 1024
MAX_TOTAL_IMAGE_BYTES = 512 * 1024 * 1024
_STREAM_FLUSH_BYTES = 65_536

_INVALID_XML_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_INVALID_SHEET_CHARS_RE = re.compile(r"[\[\]\*\?/\\:]")
_DATA_URL_RE = re.compile(
    r"^data:image/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$",
    re.IGNORECASE,
)
_JPEG_SOF_MARKERS = frozenset(
    {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
)
_TRUNCATE_SUFFIX = "\n…[truncated]"
_TRUNCATE_KEEP = MAX_CELL_TEXT_LEN - len(_TRUNCATE_SUFFIX)


def _xml_text(value: Any) -> str:
    s = value if isinstance(value, str) else str(value if value is not None else "")
    cleaned = _INVALID_XML_RE.sub("", s)
    if len(cleaned) > MAX_CELL_TEXT_LEN:
        cleaned = cleaned[:_TRUNCATE_KEEP] + _TRUNCATE_SUFFIX
    return escape(cleaned)


def _col_letter(index_zero_based: int) -> str:
    n = index_zero_based + 1
    out = []
    while n > 0:
        n, rem = divmod(n - 1, 26)
        out.append(chr(65 + rem))
    return "".join(reversed(out))


def _sanitize_sheet_name(name: str) -> str:
    cleaned = _INVALID_SHEET_CHARS_RE.sub(" ", str(name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip().strip("'")
    if not cleaned:
        return "Journal"
    if cleaned.lower() == "history":
        return "History 1"
    return cleaned[:31].rstrip("'") or "Journal"


def _parse_png_size(data: bytes) -> tuple[int, int] | None:
    if len(data) < 24 or not data.startswith(b"\x89PNG\r\n\x1a\n"):
        return None
    if data[12:16] != b"IHDR":
        return None
    width, height = struct.unpack(">II", data[16:24])
    if not (0 < width <= MAX_IMAGE_DIMENSION_PX and 0 < height <= MAX_IMAGE_DIMENSION_PX):
        return None
    return width, height


def _parse_jpeg_size(data: bytes) -> tuple[int, int] | None:
    if len(data) < 4 or not data.startswith(b"\xff\xd8"):
        return None
    pos = 2
    length = len(data)
    while pos < length:
        if data[pos] != 0xFF:
            pos += 1
            continue
        while pos < length and data[pos] == 0xFF:
            pos += 1
        if pos >= length:
            break
        marker = data[pos]
        pos += 1
        if marker in (0x01, 0xD8, 0xD9) or 0xD0 <= marker <= 0xD7:
            continue
        if pos + 2 > length:
            break
        seg_len = struct.unpack(">H", data[pos : pos + 2])[0]
        if seg_len < 2 or pos + seg_len > length:
            break
        if marker in _JPEG_SOF_MARKERS:
            if seg_len < 7:
                return None
            height, width = struct.unpack(">HH", data[pos + 3 : pos + 7])
            if not (0 < width <= MAX_IMAGE_DIMENSION_PX and 0 < height <= MAX_IMAGE_DIMENSION_PX):
                return None
            return width, height
        pos += seg_len
    return None


def _inspect_image(data: bytes) -> tuple[str, int, int] | None:
    if not data or len(data) > MAX_SINGLE_IMAGE_BYTES:
        return None
    png = _parse_png_size(data)
    if png is not None:
        return "png", png[0], png[1]
    jpg = _parse_jpeg_size(data)
    if jpg is not None:
        return "jpg", jpg[0], jpg[1]
    return None


def _fit_image_box(width: int, height: int) -> tuple[int, int, int, int]:
    scale = min(IMAGE_MAX_W_PX / width, IMAGE_MAX_H_PX / height, 1.0)
    draw_w = max(1, round(width * scale))
    draw_h = max(1, round(height * scale))
    off_x = max(0, (IMAGE_CELL_W_PX - draw_w) // 2) * EMU_PER_PX
    off_y = max(0, (IMAGE_CELL_H_PX - draw_h) // 2) * EMU_PER_PX
    return draw_w * EMU_PER_PX, draw_h * EMU_PER_PX, off_x, off_y


def _decode_data_url(data_url: str) -> bytes | None:
    match = _DATA_URL_RE.match(data_url.strip())
    if not match:
        return None
    b64 = re.sub(r"\s+", "", match.group(2))
    # Reject grossly oversized base64 strings before allocating decoded bytes.
    if len(b64) > (MAX_SINGLE_IMAGE_BYTES * 4) // 3 + 16:
        return None
    try:
        return base64.b64decode(b64, validate=True)
    except Exception:
        return None


def _cell_display_max_line(text: str, cap: int) -> int:
    if "\n" not in text:
        return len(text)
    best = 0
    for line in text.splitlines():
        n = len(line)
        if n > best:
            best = n
            if best >= cap:
                return cap
    return best


def _estimate_row_height(values: list[Any], notes_idx: int, has_images: bool) -> float:
    if has_images:
        return IMAGE_ROW_HEIGHT_PT
    max_lines = 1
    for idx, val in enumerate(values):
        if not isinstance(val, str) or not val:
            continue
        col_chars = 44 if idx == notes_idx else 28
        if "\n" not in val:
            lines = (len(val) + col_chars - 1) // col_chars
        else:
            lines = 0
            for part in val.splitlines() or [""]:
                lines += max(1, (len(part) + col_chars - 1) // col_chars)
                if lines >= 7:
                    return 110.0
        if lines > max_lines:
            max_lines = lines
            if max_lines >= 7:
                return 110.0
    return float(max(20, min(110, max_lines * 15 + 6)))


def _build_cell_xml(col_letter: str, row_num: int, value: Any, *, is_header: bool = False) -> str:
    ref = f"{col_letter}{row_num}"
    if is_header:
        return f'<c r="{ref}" s="1" t="inlineStr"><is><t xml:space="preserve">{_xml_text(value)}</t></is></c>'
    if value is None or value == "":
        return f'<c r="{ref}" s="2"/>'
    if isinstance(value, bool):
        return f'<c r="{ref}" s="2" t="inlineStr"><is><t>{"TRUE" if value else "FALSE"}</t></is></c>'
    if isinstance(value, (int, float)):
        if math.isfinite(value):
            return f'<c r="{ref}" s="3"><v>{value}</v></c>'
        return f'<c r="{ref}" s="2"/>'
    return f'<c r="{ref}" s="2" t="inlineStr"><is><t xml:space="preserve">{_xml_text(value)}</t></is></c>'


def _build_styles_xml() -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        '<fonts count="2">'
        '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'
        '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font>'
        '</fonts>'
        '<fills count="3">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/><bgColor indexed="64"/></patternFill></fill>'
        '</fills>'
        '<borders count="2">'
        '<border><left/><right/><top/><bottom/><diagonal/></border>'
        '<border>'
        '<left style="thin"><color rgb="FFCBD5E1"/></left>'
        '<right style="thin"><color rgb="FFCBD5E1"/></right>'
        '<top style="thin"><color rgb="FFCBD5E1"/></top>'
        '<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>'
        '<diagonal/>'
        '</border>'
        '</borders>'
        '<cellStyleXfs count="1">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>'
        '</cellStyleXfs>'
        '<cellXfs count="5">'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">'
        '<alignment horizontal="center" vertical="center" wrapText="1"/>'
        '</xf>'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1">'
        '<alignment vertical="center" wrapText="1"/>'
        '</xf>'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1">'
        '<alignment vertical="center"/>'
        '</xf>'
        '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1">'
        '<alignment horizontal="center" vertical="center"/>'
        '</xf>'
        '</cellXfs>'
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
        '</styleSheet>'
    )


def _build_content_types_xml(used_exts: set[str], has_drawing: bool) -> str:
    parts = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
        '<Default Extension="xml" ContentType="application/xml"/>',
    ]
    if "png" in used_exts:
        parts.append('<Default Extension="png" ContentType="image/png"/>')
    if "jpg" in used_exts:
        parts.append('<Default Extension="jpg" ContentType="image/jpeg"/>')
    parts.extend(
        [
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
            '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
        ]
    )
    if has_drawing:
        parts.append(
            '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>'
        )
    parts.append("</Types>")
    return "".join(parts)


class _BufferedZipTextWriter:
    """Batch UTF-8 XML writes so large sheets stream quickly with low memory."""

    def __init__(self, stream: BinaryIO) -> None:
        self._stream = stream
        self._chunks: list[str] = []
        self._size = 0

    def write(self, text: str) -> None:
        self._chunks.append(text)
        self._size += len(text)
        if self._size >= _STREAM_FLUSH_BYTES:
            self.flush()

    def flush(self) -> None:
        if self._chunks:
            self._stream.write("".join(self._chunks).encode("utf-8"))
            self._chunks.clear()
            self._size = 0


def build_journal_xlsx_file(
    headers: list[str],
    rows: list[dict[str, Any]],
    snapshot_lookup: Callable[[str], bytes | None],
    sheet_name: str = "Journal",
) -> tuple[BinaryIO, int, int]:
    """Stream an .xlsx workbook with embedded PNG/JPEG screenshots to a temp file.

    Media files are written with ``ZIP_STORED`` (already compressed) and never retained
    in RAM; worksheet and drawing XML are streamed directly into the archive.
    Returns ``(temp_file_at_pos_0, attached_image_count, skipped_image_count)``.
    Caller is responsible for closing the returned temp file.
    """
    clean_headers = [str(h) for h in headers[:MAX_EXCEL_COLS]]
    base_col_count = len(clean_headers)
    max_allowed_image_cols = max(0, MAX_EXCEL_COLS - base_col_count)
    capped_rows = rows[: MAX_EXCEL_ROWS - 1]
    notes_idx = next(
        (idx for idx, h in enumerate(clean_headers) if h.strip().lower() == "notes"),
        -1,
    )

    col_max_chars = [
        46 if idx == notes_idx else min(29, max(8, len(header)))
        for idx, header in enumerate(clean_headers)
    ]

    # Small metadata only: media_by_hash stores (rel_id, ext) — NEVER raw image bytes.
    media_by_hash: dict[str, tuple[str, str]] = {}
    media_list: list[tuple[str, str]] = []
    # Cache snapshot filenames -> (rel_id, width, height) | None to avoid repeat disk reads.
    filename_cache: dict[str, tuple[str, int, int] | None] = {}
    used_exts: set[str] = set()
    # Compact anchor records: (row_idx, img_idx, rel_id, width, height)
    anchors: list[tuple[int, int, str, int, int]] = []
    rows_with_images: set[int] = set()

    total_media_bytes = 0
    attached_count = 0
    skipped_count = 0
    max_images = 0

    tmp = tempfile.TemporaryFile(mode="w+b")
    try:
        with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as zf:
            # Pass 1: stream unique media straight into ZIP_STORED + measure widths/anchors.
            for row_idx, row in enumerate(capped_rows):
                vals = row.get("values") if isinstance(row, dict) else []
                if isinstance(vals, list):
                    limit = min(base_col_count, len(vals))
                    for col_idx in range(limit):
                        if col_idx == notes_idx or col_max_chars[col_idx] >= 29:
                            continue
                        val = vals[col_idx]
                        if val is None or val == "":
                            continue
                        s = val if isinstance(val, str) else str(val)
                        line_len = _cell_display_max_line(s, 29)
                        if line_len > col_max_chars[col_idx]:
                            col_max_chars[col_idx] = line_len

                raw_imgs = row.get("images") if isinstance(row, dict) else []
                if not isinstance(raw_imgs, list) or not raw_imgs:
                    continue

                img_col_idx = 0
                for spec in raw_imgs:
                    if img_col_idx >= max_allowed_image_cols:
                        skipped_count += 1
                        continue
                    if not isinstance(spec, dict):
                        skipped_count += 1
                        continue

                    resolved_meta: tuple[str, int, int] | None = None
                    filename = spec.get("filename")
                    if isinstance(filename, str) and filename.strip():
                        clean_name = filename.strip()
                        if clean_name in filename_cache:
                            resolved_meta = filename_cache[clean_name]
                        else:
                            raw_bytes = snapshot_lookup(clean_name)
                            info = _inspect_image(raw_bytes) if raw_bytes is not None else None
                            if info is not None and raw_bytes is not None:
                                ext, width, height = info
                                digest = hashlib.sha256(raw_bytes).hexdigest()
                                media_entry = media_by_hash.get(digest)
                                if media_entry is None:
                                    if total_media_bytes + len(raw_bytes) > MAX_TOTAL_IMAGE_BYTES:
                                        resolved_meta = None
                                    else:
                                        rel_id = f"rId{len(media_list) + 1}"
                                        media_name = f"image{len(media_list) + 1}.{ext}"
                                        zf.writestr(
                                            f"xl/media/{media_name}",
                                            raw_bytes,
                                            compress_type=zipfile.ZIP_STORED,
                                        )
                                        media_entry = (rel_id, media_name)
                                        media_by_hash[digest] = media_entry
                                        media_list.append(media_entry)
                                        used_exts.add(ext)
                                        total_media_bytes += len(raw_bytes)
                                        resolved_meta = (rel_id, width, height)
                                else:
                                    resolved_meta = (media_entry[0], width, height)
                            filename_cache[clean_name] = resolved_meta
                    elif isinstance(spec.get("data_url"), str):
                        raw_bytes = _decode_data_url(spec["data_url"])
                        info = _inspect_image(raw_bytes) if raw_bytes is not None else None
                        if info is not None and raw_bytes is not None:
                            ext, width, height = info
                            digest = hashlib.sha256(raw_bytes).hexdigest()
                            media_entry = media_by_hash.get(digest)
                            if media_entry is None:
                                if total_media_bytes + len(raw_bytes) > MAX_TOTAL_IMAGE_BYTES:
                                    resolved_meta = None
                                else:
                                    rel_id = f"rId{len(media_list) + 1}"
                                    media_name = f"image{len(media_list) + 1}.{ext}"
                                    zf.writestr(
                                        f"xl/media/{media_name}",
                                        raw_bytes,
                                        compress_type=zipfile.ZIP_STORED,
                                    )
                                    media_entry = (rel_id, media_name)
                                    media_by_hash[digest] = media_entry
                                    media_list.append(media_entry)
                                    used_exts.add(ext)
                                    total_media_bytes += len(raw_bytes)
                                    resolved_meta = (rel_id, width, height)
                            else:
                                resolved_meta = (media_entry[0], width, height)

                    if resolved_meta is None:
                        skipped_count += 1
                        continue
                    rel_id, width, height = resolved_meta
                    anchors.append((row_idx, img_col_idx, rel_id, width, height))
                    rows_with_images.add(row_idx)
                    attached_count += 1
                    img_col_idx += 1

                if img_col_idx > max_images:
                    max_images = img_col_idx

            all_headers = clean_headers + [f"Screenshot {i + 1}" for i in range(max_images)]
            total_cols = max(1, len(all_headers))
            total_rows = 1 + len(capped_rows)
            col_letters = [_col_letter(i) for i in range(total_cols)]
            last_col_letter = col_letters[total_cols - 1]
            has_drawing = bool(anchors)

            widths = [
                46.0 if idx == notes_idx else float(max(11, min(32, col_max_chars[idx] + 3)))
                for idx in range(base_col_count)
            ] + [IMAGE_COL_WIDTH_CHARS] * max_images

            # Pass 2: stream worksheet XML straight into ZIP.
            with zf.open("xl/worksheets/sheet1.xml", "w") as sheet_stream:
                w = _BufferedZipTextWriter(sheet_stream)
                w.write(
                    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                    f'<dimension ref="A1:{last_col_letter}{total_rows}"/>'
                    '<sheetViews><sheetView workbookViewId="0">'
                    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
                    '</sheetView></sheetViews>'
                    '<sheetFormatPr defaultRowHeight="18" customHeight="1"/>'
                    '<cols>'
                )
                for i, width in enumerate(widths):
                    w.write(f'<col min="{i + 1}" max="{i + 1}" width="{width:.2f}" customWidth="1"/>')
                w.write('</cols><sheetData><row r="1" ht="26" customHeight="1">')
                for col_idx, text in enumerate(all_headers):
                    w.write(_build_cell_xml(col_letters[col_idx], 1, text, is_header=True))
                w.write("</row>")

                for row_idx, row in enumerate(capped_rows):
                    excel_row = row_idx + 2
                    vals = row.get("values") if isinstance(row, dict) else []
                    row_list = vals if isinstance(vals, list) else []
                    has_imgs = row_idx in rows_with_images
                    height_pt = _estimate_row_height(row_list, notes_idx, has_imgs)
                    w.write(f'<row r="{excel_row}" ht="{height_pt:.1f}" customHeight="1">')
                    for col_idx in range(base_col_count):
                        val = row_list[col_idx] if col_idx < len(row_list) else ""
                        w.write(_build_cell_xml(col_letters[col_idx], excel_row, val))
                    for img_idx in range(max_images):
                        w.write(f'<c r="{col_letters[base_col_count + img_idx]}{excel_row}" s="4"/>')
                    w.write("</row>")

                w.write(
                    "</sheetData>"
                    f'<autoFilter ref="A1:{last_col_letter}{total_rows}"/>'
                    '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>'
                )
                if has_drawing:
                    w.write('<drawing r:id="rId1"/>')
                w.write("</worksheet>")
                w.flush()

            # Pass 3: stream drawing XML + relationships when images exist.
            if has_drawing:
                with zf.open("xl/drawings/drawing1.xml", "w") as drw_stream:
                    dw = _BufferedZipTextWriter(drw_stream)
                    dw.write(
                        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                        '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" '
                        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
                        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                    )
                    for pic_id, (row_idx, img_idx, rel_id, width, height) in enumerate(anchors, start=1):
                        cx, cy, off_x, off_y = _fit_image_box(width, height)
                        col0 = base_col_count + img_idx
                        row0 = row_idx + 1
                        dw.write(
                            '<xdr:oneCellAnchor editAs="oneCell">'
                            f'<xdr:from><xdr:col>{col0}</xdr:col><xdr:colOff>{off_x}</xdr:colOff>'
                            f'<xdr:row>{row0}</xdr:row><xdr:rowOff>{off_y}</xdr:rowOff></xdr:from>'
                            f'<xdr:ext cx="{cx}" cy="{cy}"/>'
                            '<xdr:pic>'
                            '<xdr:nvPicPr>'
                            f'<xdr:cNvPr id="{pic_id}" name="Screenshot {pic_id}"/>'
                            '<xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr>'
                            '</xdr:nvPicPr>'
                            '<xdr:blipFill>'
                            f'<a:blip r:embed="{rel_id}"/>'
                            '<a:stretch><a:fillRect/></a:stretch>'
                            '</xdr:blipFill>'
                            '<xdr:spPr>'
                            f'<a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>'
                            '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
                            '</xdr:spPr>'
                            '</xdr:pic>'
                            '<xdr:clientData/>'
                            '</xdr:oneCellAnchor>'
                        )
                    dw.write("</xdr:wsDr>")
                    dw.flush()

                drawing_rels = [
                    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
                    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
                ]
                for rel_id, media_name in media_list:
                    drawing_rels.append(
                        f'<Relationship Id="{rel_id}" '
                        'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
                        f'Target="../media/{media_name}"/>'
                    )
                drawing_rels.append("</Relationships>")
                zf.writestr(
                    "xl/worksheets/_rels/sheet1.xml.rels",
                    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                    '<Relationship Id="rId1" '
                    'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" '
                    'Target="../drawings/drawing1.xml"/>'
                    '</Relationships>',
                )
                zf.writestr("xl/drawings/_rels/drawing1.xml.rels", "".join(drawing_rels))

            safe_sheet = _xml_text(_sanitize_sheet_name(sheet_name))
            zf.writestr("[Content_Types].xml", _build_content_types_xml(used_exts, has_drawing))
            zf.writestr(
                "_rels/.rels",
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" '
                'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
                'Target="xl/workbook.xml"/>'
                '</Relationships>',
            )
            zf.writestr(
                "xl/workbook.xml",
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                f'<sheets><sheet name="{safe_sheet}" sheetId="1" r:id="rId1"/></sheets>'
                '</workbook>',
            )
            zf.writestr(
                "xl/_rels/workbook.xml.rels",
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" '
                'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
                'Target="worksheets/sheet1.xml"/>'
                '<Relationship Id="rId2" '
                'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" '
                'Target="styles.xml"/>'
                '</Relationships>',
            )
            zf.writestr("xl/styles.xml", _build_styles_xml())

        tmp.seek(0)
        return tmp, attached_count, skipped_count
    except Exception:
        tmp.close()
        raise


def build_journal_xlsx(
    headers: list[str],
    rows: list[dict[str, Any]],
    snapshot_lookup: Callable[[str], bytes | None],
    sheet_name: str = "Journal",
) -> tuple[bytes, int, int]:
    """Convenience wrapper returning the workbook as ``bytes``."""
    tmp, attached, skipped = build_journal_xlsx_file(
        headers=headers,
        rows=rows,
        snapshot_lookup=snapshot_lookup,
        sheet_name=sheet_name,
    )
    try:
        return tmp.read(), attached, skipped
    finally:
        tmp.close()
