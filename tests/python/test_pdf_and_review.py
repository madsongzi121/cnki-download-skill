from __future__ import annotations

import csv
import tempfile
import unittest
from pathlib import Path

from cnki_tools.pdf_tools import extract_pdf_text, verify_pdf
from cnki_tools.review_prep import build_review_bundle, load_manifest_items


def build_pdf_bytes(page_texts: list[str]) -> bytes:
    """Build a minimal valid multi-page PDF byte stream without external libraries."""
    objects: list[bytes] = []

    def add_obj(body: str) -> int:
        idx = len(objects) + 1
        objects.append(f"{idx} 0 obj\n{body}\nendobj\n".encode("ascii"))
        return idx

    add_obj("<< /Type /Catalog /Pages 2 0 R >>")
    # Placeholder for Pages obj (index 2)
    objects.append(b"")
    font_id = add_obj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")

    page_ids: list[int] = []
    for text in page_texts:
        safe = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        stream = f"BT /F1 12 Tf 72 720 Td ({safe}) Tj ET".encode("ascii")
        content_id = add_obj(f"<< /Length {len(stream)} >>\nstream\n{stream.decode('ascii')}\nendstream")
        pid = add_obj(
            f"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 {font_id} 0 R >> >> "
            f"/MediaBox [0 0 612 792] /Contents {content_id} 0 R >>"
        )
        page_ids.append(pid)

    kids = " ".join(f"{pid} 0 R" for pid in page_ids)
    objects[1] = f"2 0 obj\n<< /Type /Pages /Kids [{kids}] /Count {len(page_ids)} >>\nendobj\n".encode("ascii")

    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode("ascii"))
    for i in range(1, len(objects) + 1):
        out.extend(f"{offsets[i]:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(out)


class TestPdfAndReview(unittest.TestCase):
    def test_verify_and_extract_multipage_pdf(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_p = Path(tmp)
            p_ok = tmp_p / "ok.pdf"
            p_ok.write_bytes(
                build_pdf_bytes(
                    [
                        "Page one has sufficient academic text content for verification and extraction testing.",
                        "Page two continues the discussion of service design methodology and empirical results.",
                    ]
                )
            )
            v = verify_pdf(p_ok)
            self.assertTrue(v["valid"])
            self.assertEqual(v["page_count"], 2)
            self.assertIsNotNone(v["sha256"])

            ext = extract_pdf_text(p_ok, tmp_p / "out", {"cnki_id": "CJFD:T1", "title": "Test Paper"})
            self.assertTrue(ext["ok"])
            self.assertFalse(ext["needs_ocr"])
            md = Path(ext["markdown_path"]).read_text(encoding="utf-8")
            self.assertIn("## [p.1]", md)
            self.assertIn("## [p.2]", md)

    def test_verify_rejects_corrupt_and_zero_page_and_flags_scan_pdf(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_p = Path(tmp)
            p_bad = tmp_p / "bad.pdf"
            p_bad.write_bytes(b"NOT A PDF")
            self.assertFalse(verify_pdf(p_bad)["valid"])

            p_zero = tmp_p / "zero.pdf"
            p_zero.write_bytes(build_pdf_bytes([]))
            vz = verify_pdf(p_zero)
            self.assertFalse(vz["valid"])
            self.assertEqual(vz["error"], "zero_pages")

            p_blank = tmp_p / "blank.pdf"
            p_blank.write_bytes(build_pdf_bytes([""]))
            ext = extract_pdf_text(p_blank, tmp_p / "out", {"cnki_id": "CJFD:SCAN", "title": "Scanned"})
            self.assertTrue(ext["ok"])
            self.assertTrue(ext["needs_ocr"])

    def test_build_review_bundle(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            items = [
                {
                    "cnki_id": "CJFD:R1",
                    "title": "护理服务设计综述",
                    "authors": ["张三", "李四"],
                    "journal": "中华护理杂志",
                    "date": "2025-01-10",
                    "type": "期刊",
                    "volume": "60",
                    "issue": "1",
                    "pages": "10-18",
                    "coreLabel": "北大核心/CSSCI",
                    "abstract": "综述摘要",
                    "keywords": ["护理", "服务设计"],
                    "pdfPath": "/tmp/mock.pdf",
                    "pageCount": 9,
                    "needsOcr": False,
                }
            ]
            out_dir = Path(tmp) / "review"
            res = build_review_bundle(items, out_dir, topic="护理服务设计")
            self.assertTrue(res["ok"])
            self.assertTrue(Path(res["evidenceMatrixPath"]).exists())
            self.assertTrue(Path(res["gbt7714Path"]).exists())
            self.assertTrue(Path(res["bibtexPath"]).exists())
            self.assertTrue(Path(res["bundlePath"]).exists())
            gbt = Path(res["gbt7714Path"]).read_text(encoding="utf-8")
            self.assertIn("[1] 张三, 李四. 护理服务设计综述[J]. 中华护理杂志, 2025, 60(1): 10-18.", gbt)
            with Path(res["evidenceMatrixPath"]).open("r", encoding="utf-8-sig") as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["cnki_id"], "CJFD:R1")

    def test_load_manifest_items_dedups_catalog_and_manifest(self) -> None:
        import json

        with tempfile.TemporaryDirectory() as tmp:
            cat_p = Path(tmp) / "catalog.json"
            man_p = Path(tmp) / "manifest.json"
            cat_p.write_text(
                json.dumps(
                    {
                        "entries": [
                            {"title": "护理服务设计", "doi": "10.1/a", "journal": "中华护理杂志", "date": "2025"},
                            {"title": "另一篇论文", "doi": "10.1/b", "journal": "装饰", "date": "2024"},
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            man_p.write_text(
                json.dumps(
                    {
                        "items": {
                            "doi::10.1/a": {
                                "cnki_id": "CJFD:X1",
                                "title": "护理服务设计",
                                "doi": "10.1/a",
                                "pdfPath": "/tmp/x1.pdf",
                                "pageCount": 5,
                            }
                        }
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            merged = load_manifest_items(man_p, cat_p)
            self.assertEqual(len(merged), 2)
            first = [x for x in merged if x["doi"] == "10.1/a"][0]
            self.assertEqual(first["cnki_id"], "CJFD:X1")
            self.assertEqual(first["pdfPath"], "/tmp/x1.pdf")


if __name__ == "__main__":
    unittest.main()
