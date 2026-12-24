"""Standard PDF verification and page-indexed text extraction (no DRM/KDH decryption)."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, Optional

from pypdf import PdfReader

from .schema import clean_text, safe_filename_part, split_authors, split_keywords


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def verify_pdf(pdf_path: Path) -> dict[str, Any]:
    """Strictly verify a standard unencrypted PDF file (header, parseable structure, page_count > 0)."""
    if not pdf_path.exists() or not pdf_path.is_file():
        return {"valid": False, "page_count": 0, "sha256": None, "file_size": 0, "error": "file_not_found"}

    size = pdf_path.stat().st_size
    if size <= 0:
        return {"valid": False, "page_count": 0, "sha256": None, "file_size": 0, "error": "empty_file"}

    with pdf_path.open("rb") as f:
        header = f.read(8)
    if not header.startswith(b"%PDF-"):
        return {
            "valid": False,
            "page_count": 0,
            "sha256": _sha256_file(pdf_path),
            "file_size": size,
            "error": "invalid_pdf_header",
        }

    sha = _sha256_file(pdf_path)
    try:
        reader = PdfReader(str(pdf_path), strict=False)
        if getattr(reader, "is_encrypted", False):
            return {
                "valid": False,
                "page_count": 0,
                "sha256": sha,
                "file_size": size,
                "error": "encrypted_pdf_unsupported",
            }
        page_count = len(reader.pages)
        if page_count <= 0:
            return {
                "valid": False,
                "page_count": 0,
                "sha256": sha,
                "file_size": size,
                "error": "zero_pages",
            }
        # Touch first page object to catch truncated xref/body corruption early
        _ = reader.pages[0]
        return {
            "valid": True,
            "page_count": page_count,
            "sha256": sha,
            "file_size": size,
            "error": None,
        }
    except Exception as exc:
        return {
            "valid": False,
            "page_count": 0,
            "sha256": sha,
            "file_size": size,
            "error": f"parse_error: {exc}",
        }


def extract_pdf_text(
    pdf_path: Path,
    out_dir: Path,
    paper_meta: Optional[dict[str, Any]] = None,
    min_avg_chars_per_page: int = 40,
    force: bool = False,
) -> dict[str, Any]:
    """Extract per-page text from a verified standard PDF into JSON and Markdown with [p.N] anchors."""
    meta = paper_meta or {}
    verify = verify_pdf(pdf_path)
    if not verify["valid"]:
        return {
            "ok": False,
            "error": verify["error"],
            "pdf_path": str(pdf_path),
            "page_count": verify["page_count"],
            "needs_ocr": False,
        }

    out_dir.mkdir(parents=True, exist_ok=True)
    cid = clean_text(meta.get("cnki_id") or meta.get("id") or pdf_path.stem)
    safe_id = safe_filename_part(cid, max_len=80)
    json_path = out_dir / f"{safe_id}.pages.json"
    md_path = out_dir / f"{safe_id}.md"

    if not force and json_path.exists() and md_path.exists():
        existing = json.loads(json_path.read_text(encoding="utf-8"))
        return {
            "ok": True,
            "skipped": True,
            "cnki_id": cid,
            "page_count": existing.get("page_count", verify["page_count"]),
            "total_chars": existing.get("total_chars", 0),
            "avg_chars_per_page": existing.get("avg_chars_per_page", 0.0),
            "needs_ocr": bool(existing.get("needs_ocr", False)),
            "pages_json_path": str(json_path),
            "markdown_path": str(md_path),
        }

    reader = PdfReader(str(pdf_path), strict=False)
    pages: list[dict[str, Any]] = []
    total_chars = 0
    for idx, page in enumerate(reader.pages, 1):
        try:
            raw_text = page.extract_text() or ""
        except Exception:
            raw_text = ""
        text = raw_text.strip()
        char_count = len("".join(text.split()))
        total_chars += char_count
        pages.append({"page": idx, "text": text, "char_count": char_count})

    page_count = len(pages)
    avg_chars = (total_chars / page_count) if page_count > 0 else 0.0
    needs_ocr = avg_chars < min_avg_chars_per_page

    payload = {
        "cnki_id": cid,
        "title": clean_text(meta.get("title") or pdf_path.stem),
        "authors": split_authors(meta.get("authors") or meta.get("author")),
        "journal": clean_text(meta.get("journal")),
        "date": clean_text(meta.get("date")),
        "pdf_path": str(pdf_path),
        "sha256": verify["sha256"],
        "page_count": page_count,
        "total_chars": total_chars,
        "avg_chars_per_page": round(avg_chars, 2),
        "needs_ocr": needs_ocr,
        "pages": pages,
    }
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    md_lines = [
        "---",
        f'cnki_id: "{cid}"',
        f'title: "{payload["title"].replace(chr(34), chr(39))}"',
        f'journal: "{payload["journal"].replace(chr(34), chr(39))}"',
        f'date: "{payload["date"]}"',
        f"page_count: {page_count}",
        f"needs_ocr: {'true' if needs_ocr else 'false'}",
        f'keywords: {json.dumps(split_keywords(meta.get("keywords")), ensure_ascii=False)}',
        "---",
        "",
        f"# {payload['title']}",
        "",
    ]
    if needs_ocr:
        md_lines.extend(
            [
                f"> ⚠️ 平均每页有效字符仅 {avg_chars:.1f}（< {min_avg_chars_per_page}），疑似扫描版或图像型 PDF，建议执行 OCR 后再用于精读与引用。",
                "",
            ]
        )
    for p in pages:
        md_lines.append(f"## [p.{p['page']}]")
        md_lines.append("")
        md_lines.append(p["text"] if p["text"] else "_（本页未提取到可选中文本）_")
        md_lines.append("")
    md_path.write_text("\n".join(md_lines), encoding="utf-8")

    return {
        "ok": True,
        "skipped": False,
        "cnki_id": cid,
        "page_count": page_count,
        "total_chars": total_chars,
        "avg_chars_per_page": round(avg_chars, 2),
        "needs_ocr": needs_ocr,
        "pages_json_path": str(json_path),
        "markdown_path": str(md_path),
    }
