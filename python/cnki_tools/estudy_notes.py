"""Parse, deduplicate, match, and classify CNKI E-Study exported reading notes.

Supported formats: .docx (table & paragraph layouts), .xlsx, .md, .txt, .html, .json.
All matching is strictly high-confidence (never forces unrelated papers together).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Optional

from .schema import clean_text, extract_year, normalize_title, split_authors, split_keywords

NOTE_COL_ALIASES: dict[str, tuple[str, ...]] = {
    "paper_title": ("题名", "文献题名", "文献", "篇名", "来源文献", "所属文献", "标题", "title", "paper_title"),
    "paper_author": ("作者", "author", "authors", "paper_author"),
    "paper_journal": ("来源", "期刊", "刊名", "文献来源", "journal", "source"),
    "paper_year": ("年份", "发表时间", "出版时间", "年", "year", "date"),
    "cnki_id": ("cnki_id", "文献id", "id"),
    "doi": ("doi", "DOI"),
    "quote": ("摘录", "原文", "划线", "原文摘录", "引用内容", "高亮", "quote", "excerpt", "highlight"),
    "comment": ("笔记", "批注", "心得", "内容", "评论", "笔记内容", "想法", "comment", "note", "notes"),
    "tags": ("标签", "主题", "分类", "关键词", "tag", "tags", "topic"),
    "page": ("页码", "位置", "页数", "page", "location"),
    "section": ("章节", "笔记分类", "标题分类", "section", "heading"),
    "created_at": ("创建时间", "时间", "日期", "修改时间", "created_at", "timestamp"),
}

DIM_KEYWORDS: dict[str, tuple[str, ...]] = {
    "research_question": ("研究问题", "研究目标", "研究目的", "目的", "问题", "rq"),
    "methodology": ("研究方法", "方法", "研究设计", "样本", "研究对象", "工具", "模型", "实验", "method", "methodology"),
    "key_findings": ("研究结论", "核心发现", "结论", "发现", "结果", "贡献", "finding", "findings", "result", "conclusion"),
    "limitations": ("研究局限", "局限", "不足", "展望", "缺点", "limitation", "limitations", "future"),
}

FIELD_LINE_RE = re.compile(
    r"^(?:【\s*(题名|文献|来源文献|作者|期刊|来源|年份|DOI|doi|摘录|原文|划线|笔记|批注|心得|标签|主题|页码|位置|章节|时间|CNKI_ID)\s*】|"
    r"(题名|文献|来源文献|作者|期刊|来源|年份|DOI|doi|摘录|原文|划线|笔记|批注|心得|标签|主题|页码|位置|章节|时间|CNKI_ID)\s*[:：])\s*(.*)$"
)
MD_HEADING_RE = re.compile(r"^(#{1,4})\s+(.*)$")
INLINE_TAG_RE = re.compile(r"(?<!\S)#([0-9A-Za-z\u4e00-\u9fff_-]+)")
PAGE_ANCHOR_RE = re.compile(r"\[\s*[pP]\.?\s*(\d+(?:\s*-\s*\d+)?)\s*\]|第\s*(\d+(?:\s*-\s*\d+)?)\s*页")
BOOK_TITLE_RE = re.compile(r"^《([^》]+)》\s*(.*)$")
NUMBERED_TITLE_RE = re.compile(r"^\d+[\.、）\)]\s*(.+)$")


def _read_text_with_fallback(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _normalize_page(raw_page: Any) -> str:
    s = clean_text(raw_page)
    if not s:
        return ""
    m = PAGE_ANCHOR_RE.search(s)
    if m:
        return f"p.{(m.group(1) or m.group(2)).replace(' ', '')}"
    if re.fullmatch(r"\d+(?:\s*-\s*\d+)?", s):
        return f"p.{s.replace(' ', '')}"
    if re.fullmatch(r"[pP]\.?\s*\d+(?:\s*-\s*\d+)?", s):
        digits = re.sub(r"[^0-9-]", "", s)
        return f"p.{digits}"
    return s


def _map_note_columns(headers: list[str]) -> dict[str, int]:
    col_map: dict[str, int] = {}
    lowered = {clean_text(h).lower(): idx for idx, h in enumerate(headers) if clean_text(h)}
    for canonical, aliases in NOTE_COL_ALIASES.items():
        for alias in aliases:
            key = alias.lower()
            if key in lowered:
                col_map[canonical] = lowered[key]
                break
    return col_map


def _normalize_note(raw: dict[str, Any], source_file: str) -> Optional[dict[str, Any]]:
    quote = clean_text(raw.get("quote"))
    comment = clean_text(raw.get("comment"))
    if not quote and not comment:
        return None
    tags = split_keywords(raw.get("tags"))
    # Also harvest inline #tags from comment
    for t in INLINE_TAG_RE.findall(comment):
        if t and t not in tags:
            tags.append(t)
    page = _normalize_page(raw.get("page"))
    if not page:
        for text_blob in (quote, comment):
            m = PAGE_ANCHOR_RE.search(text_blob)
            if m:
                page = f"p.{(m.group(1) or m.group(2)).replace(' ', '')}"
                break

    return {
        "note_id": clean_text(raw.get("note_id")),
        "source_file": clean_text(raw.get("source_file") or source_file),
        "paper_title": clean_text(raw.get("paper_title") or raw.get("title")).strip("《》"),
        "paper_author": clean_text(raw.get("paper_author") or raw.get("author")),
        "paper_journal": clean_text(raw.get("paper_journal") or raw.get("journal")),
        "paper_year": clean_text(raw.get("paper_year") or raw.get("year")),
        "cnki_id": clean_text(raw.get("cnki_id")),
        "doi": clean_text(raw.get("doi")),
        "matched_key": clean_text(raw.get("matched_key")),
        "match_method": clean_text(raw.get("match_method") or "unmatched"),
        "quote": quote,
        "comment": comment,
        "tags": tags,
        "page": page,
        "section": clean_text(raw.get("section")),
        "created_at": clean_text(raw.get("created_at")),
    }


def _map_label_to_field(label: str) -> str:
    lb = clean_text(label).lower()
    if lb in ("题名", "文献", "来源文献"):
        return "paper_title"
    if lb == "作者":
        return "paper_author"
    if lb in ("期刊", "来源"):
        return "paper_journal"
    if lb == "年份":
        return "paper_year"
    if lb == "doi":
        return "doi"
    if lb == "cnki_id":
        return "cnki_id"
    if lb in ("摘录", "原文", "划线"):
        return "quote"
    if lb in ("笔记", "批注", "心得"):
        return "comment"
    if lb in ("标签", "主题"):
        return "tags"
    if lb in ("页码", "位置"):
        return "page"
    if lb == "章节":
        return "section"
    if lb == "时间":
        return "created_at"
    return "comment"


def _parse_rows_as_notes(rows: list[list[Any]], source_file: str) -> list[dict[str, Any]]:
    if len(rows) < 2:
        return []
    header_idx = -1
    col_map: dict[str, int] = {}
    for idx in range(min(3, len(rows))):
        candidate = _map_note_columns([clean_text(c) for c in rows[idx]])
        if ("quote" in candidate or "comment" in candidate) and len(candidate) >= 2:
            header_idx = idx
            col_map = candidate
            break
    if header_idx < 0:
        return []

    notes: list[dict[str, Any]] = []
    for row in rows[header_idx + 1 :]:
        raw: dict[str, Any] = {}
        for canonical, col_i in col_map.items():
            val = row[col_i] if col_i < len(row) else ""
            raw[canonical] = "" if val is None else str(val)
        n = _normalize_note(raw, source_file)
        if n:
            notes.append(n)
    return notes


def parse_notes_markdown_or_text(text: str, source_file: str) -> list[dict[str, Any]]:
    """Parse Markdown or structured key-value E-Study exported notes."""
    notes: list[dict[str, Any]] = []
    ctx: dict[str, Any] = {
        "paper_title": "",
        "paper_author": "",
        "paper_journal": "",
        "paper_year": "",
        "cnki_id": "",
        "doi": "",
        "section": "",
    }
    cur: dict[str, Any] = {}
    last_field: Optional[str] = None

    def flush() -> None:
        nonlocal cur, last_field
        if cur.get("quote") or cur.get("comment"):
            merged = {**ctx, **cur}
            n = _normalize_note(merged, source_file)
            if n:
                notes.append(n)
        cur = {}
        last_field = None

    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            flush()
            continue

        # Separator line between records
        if re.fullmatch(r"[-=]{3,}", line):
            flush()
            continue

        # Markdown heading acts as paper title context
        mh = MD_HEADING_RE.match(line)
        if mh:
            flush()
            heading_text = clean_text(mh.group(2))
            if heading_text:
                ctx["paper_title"] = heading_text.strip("《》")
            continue

        # Structured field line: 【摘录】... or 笔记：...
        mf = FIELD_LINE_RE.match(line)
        if mf:
            label = mf.group(1) or mf.group(2)
            value = mf.group(3).strip()
            field = _map_label_to_field(label)
            if field in ("paper_title", "paper_author", "paper_journal", "paper_year", "doi", "cnki_id"):
                if field == "paper_title" and (cur.get("quote") or cur.get("comment")):
                    flush()
                ctx[field] = value.strip("《》") if field == "paper_title" else value
                last_field = None
            else:
                if field == "quote" and cur.get("quote"):
                    flush()
                cur[field] = f"{cur[field]} {value}".strip() if cur.get(field) and field != "tags" else value
                last_field = field
            continue

        # Book title line like 《三叉神经痛护理研究》
        mb = BOOK_TITLE_RE.match(line)
        if mb and not cur.get("quote") and not cur.get("comment"):
            ctx["paper_title"] = clean_text(mb.group(1))
            if mb.group(2).strip():
                ctx["paper_author"] = clean_text(mb.group(2))
            continue

        # Markdown blockquote -> quote
        if line.startswith(">"):
            qtext = line.lstrip(">").strip()
            if qtext:
                cur["quote"] = f"{cur['quote']} {qtext}".strip() if cur.get("quote") else qtext
                last_field = "quote"
            continue

        # Bullet item -> comment (unless we have continuation of quote)
        if re.match(r"^[-*•]\s+", line):
            btext = re.sub(r"^[-*•]\s+", "", line).strip()
            if cur.get("comment") and not cur.get("quote"):
                flush()
            cur["comment"] = f"{cur['comment']} {btext}".strip() if cur.get("comment") else btext
            last_field = "comment"
            continue

        # Plain text continuation
        if last_field in ("quote", "comment"):
            cur[last_field] = f"{cur[last_field]} {line}".strip()
        elif ctx.get("paper_title"):
            cur["comment"] = f"{cur['comment']} {line}".strip() if cur.get("comment") else line
            last_field = "comment"

    flush()
    return notes


def parse_notes_docx(path: Path) -> list[dict[str, Any]]:
    """Parse CNKI E-Study Word (.docx) exported notes supporting both table and paragraph layouts."""
    try:
        from docx import Document  # type: ignore
    except ImportError as exc:
        raise RuntimeError("解析 .docx 研学笔记需要安装 python-docx：pip install python-docx") from exc

    doc = Document(str(path))
    source_file = str(path)
    notes: list[dict[str, Any]] = []

    # 1. Table-based layout
    for table in doc.tables:
        rows = [[cell.text for cell in row.cells] for row in table.rows]
        notes.extend(_parse_rows_as_notes(rows, source_file))

    # 2. Paragraph-based layout (always scan if tables produced nothing)
    if not notes:
        synthetic_lines: list[str] = []
        for para in doc.paragraphs:
            text = clean_text(para.text)
            if not text:
                synthetic_lines.append("")
                continue
            style_name = clean_text(getattr(para.style, "name", "")).lower()
            is_heading = "heading" in style_name or "标题" in style_name or style_name == "title"
            if is_heading and not FIELD_LINE_RE.match(text):
                m_num = NUMBERED_TITLE_RE.match(text)
                title_text = m_num.group(1) if m_num else text
                synthetic_lines.append(f"## {title_text}")
            elif not FIELD_LINE_RE.match(text) and NUMBERED_TITLE_RE.match(text) and all(run.bold for run in para.runs if run.text.strip()):
                synthetic_lines.append(f"## {NUMBERED_TITLE_RE.match(text).group(1)}")
            else:
                synthetic_lines.append(text)
        notes.extend(parse_notes_markdown_or_text("\n".join(synthetic_lines), source_file))

    return notes


def parse_notes_xlsx(path: Path) -> list[dict[str, Any]]:
    """Parse CNKI E-Study Excel (.xlsx) exported notes."""
    try:
        import openpyxl  # type: ignore
    except ImportError as exc:
        raise RuntimeError("解析 .xlsx 研学笔记需要安装 openpyxl：pip install openpyxl") from exc

    wb = openpyxl.load_workbook(str(path), read_only=True, data_only=True)
    try:
        notes: list[dict[str, Any]] = []
        for sheet in wb.worksheets:
            rows = [list(r) for r in sheet.iter_rows(values_only=True)]
            if len(rows) >= 2:
                notes.extend(_parse_rows_as_notes(rows, str(path)))
        return notes
    finally:
        wb.close()


def parse_notes_html(path: Path) -> list[dict[str, Any]]:
    """Parse HTML exported notes (prefers tables, falls back to heading/paragraph text)."""
    try:
        from bs4 import BeautifulSoup  # type: ignore
    except ImportError as exc:
        raise RuntimeError("解析 .html 研学笔记需要安装 beautifulsoup4：pip install beautifulsoup4") from exc

    html = _read_text_with_fallback(path)
    soup = BeautifulSoup(html, "html.parser")
    notes: list[dict[str, Any]] = []
    for table in soup.find_all("table"):
        rows = [[cell.get_text(" ", strip=True) for cell in tr.find_all(["th", "td"])] for tr in table.find_all("tr")]
        notes.extend(_parse_rows_as_notes(rows, str(path)))
    if not notes:
        lines: list[str] = []
        for el in soup.find_all(["h1", "h2", "h3", "h4", "p", "li", "blockquote"]):
            txt = clean_text(el.get_text(" ", strip=True))
            if not txt:
                continue
            if el.name in ("h1", "h2", "h3", "h4"):
                lines.append(f"## {txt}")
            elif el.name == "blockquote":
                lines.append(f"> {txt}")
            else:
                lines.append(txt)
        notes.extend(parse_notes_markdown_or_text("\n".join(lines), str(path)))
    return notes


def parse_notes_json(path: Path) -> list[dict[str, Any]]:
    data = json.loads(_read_text_with_fallback(path))
    raw_list = data if isinstance(data, list) else data.get("notes", []) if isinstance(data, dict) else []
    notes: list[dict[str, Any]] = []
    for item in raw_list:
        if isinstance(item, dict):
            n = _normalize_note(item, str(path))
            if n:
                notes.append(n)
    return notes


def parse_notes_file(path: Path) -> list[dict[str, Any]]:
    """Dispatch note parsing based on file extension."""
    if not path.exists():
        raise FileNotFoundError(f"Notes file not found: {path}")
    ext = path.suffix.lower()
    if ext == ".docx":
        return parse_notes_docx(path)
    if ext == ".xlsx":
        return parse_notes_xlsx(path)
    if ext in (".html", ".htm"):
        return parse_notes_html(path)
    if ext == ".json":
        return parse_notes_json(path)
    return parse_notes_markdown_or_text(_read_text_with_fallback(path), str(path))


def _authors_conflict(note_author: str, paper: dict[str, Any]) -> bool:
    na = set(normalize_title(a) for a in split_authors(note_author) if normalize_title(a))
    pa = set(normalize_title(a) for a in split_authors(paper.get("authors") or paper.get("author")) if normalize_title(a))
    if not na or not pa:
        return False
    return na.isdisjoint(pa)


def _years_conflict(note_year: str, paper: dict[str, Any]) -> bool:
    ny = extract_year(note_year)
    py = extract_year(paper.get("date", ""))
    if not ny or not py:
        return False
    return ny != py


def _paper_match_key(paper: dict[str, Any]) -> str:
    cid = clean_text(paper.get("cnki_id") or paper.get("id"))
    if cid:
        return cid
    doi = clean_text(paper.get("doi")).lower()
    if doi:
        return f"doi::{doi}"
    return f"title::{normalize_title(paper.get('title', ''))}"


def match_notes_to_catalog(
    notes: list[dict[str, Any]],
    papers: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Strictly match notes to catalog/manifest papers. Ambiguous notes stay unmatched."""
    by_id: dict[str, dict[str, Any]] = {}
    by_doi: dict[str, dict[str, Any]] = {}
    by_title: dict[str, list[dict[str, Any]]] = {}

    for p in papers:
        cid = clean_text(p.get("cnki_id") or p.get("id")).upper()
        if cid:
            by_id[cid] = p
        doi = clean_text(p.get("doi")).lower()
        if doi:
            by_doi[doi] = p
        tn = normalize_title(p.get("title", ""))
        if tn:
            by_title.setdefault(tn, []).append(p)

    matched_out: list[dict[str, Any]] = []
    unmatched_out: list[dict[str, Any]] = []

    for note in notes:
        item = dict(note)
        chosen: Optional[dict[str, Any]] = None
        method = "unmatched"

        ncid = clean_text(item.get("cnki_id")).upper()
        ndoi = clean_text(item.get("doi")).lower()
        ntitle = normalize_title(item.get("paper_title", ""))

        if ncid and ncid in by_id:
            chosen = by_id[ncid]
            method = "cnki_id"
        elif ndoi and ndoi in by_doi:
            chosen = by_doi[ndoi]
            method = "doi"
        elif ntitle and ntitle in by_title:
            candidates = by_title[ntitle]
            if len(candidates) == 1:
                c = candidates[0]
                if not (_authors_conflict(item.get("paper_author", ""), c) and _years_conflict(item.get("paper_year", ""), c)):
                    chosen = c
                    method = "exact_title"
            else:
                refined = [
                    c for c in candidates
                    if not _authors_conflict(item.get("paper_author", ""), c)
                    and not _years_conflict(item.get("paper_year", ""), c)
                ]
                if len(refined) == 1:
                    chosen = refined[0]
                    method = "exact_title"
        elif ntitle and len(ntitle) >= 6:
            hits = [
                p for p in papers
                if len(normalize_title(p.get("title", ""))) >= 6
                and (ntitle in normalize_title(p.get("title", "")) or normalize_title(p.get("title", "")) in ntitle)
                and not _authors_conflict(item.get("paper_author", ""), p)
                and not _years_conflict(item.get("paper_year", ""), p)
            ]
            if len(hits) == 1:
                chosen = hits[0]
                method = "title_containment"

        if chosen is not None:
            item["matched_key"] = _paper_match_key(chosen)
            item["cnki_id"] = clean_text(chosen.get("cnki_id") or chosen.get("id")) or item.get("cnki_id", "")
            item["paper_title"] = clean_text(chosen.get("title")) or item["paper_title"]
            item["match_method"] = method
            matched_out.append(item)
        else:
            item["matched_key"] = ""
            item["match_method"] = "unmatched"
            unmatched_out.append(item)

    return matched_out, unmatched_out


def _note_dedupe_key(note: dict[str, Any]) -> tuple[str, str, str, str]:
    paper_ref = clean_text(note.get("matched_key")) or normalize_title(note.get("paper_title", ""))
    return (
        paper_ref,
        normalize_title(note.get("quote", "")),
        normalize_title(note.get("comment", "")),
        _normalize_page(note.get("page", "")),
    )


def merge_and_save_notes(
    existing_notes: list[dict[str, Any]],
    incoming_notes: list[dict[str, Any]],
    papers: list[dict[str, Any]],
) -> dict[str, Any]:
    """Match notes first (so DOI/CNKI-ID-only notes canonicalize identically), then deduplicate and assign note_id."""
    ex_matched, ex_unmatched = match_notes_to_catalog(existing_notes, papers)
    in_matched, in_unmatched = match_notes_to_catalog(incoming_notes, papers)

    seen: set[tuple[str, str, str, str]] = set()
    matched_out: list[dict[str, Any]] = []
    unmatched_out: list[dict[str, Any]] = []
    added = 0

    for n in ex_matched:
        dk = _note_dedupe_key(n)
        if dk not in seen:
            seen.add(dk)
            matched_out.append(n)
    for n in ex_unmatched:
        dk = _note_dedupe_key(n)
        if dk not in seen:
            seen.add(dk)
            unmatched_out.append(n)

    for n in in_matched:
        dk = _note_dedupe_key(n)
        if dk not in seen:
            seen.add(dk)
            matched_out.append(n)
            added += 1
    for n in in_unmatched:
        dk = _note_dedupe_key(n)
        if dk not in seen:
            seen.add(dk)
            unmatched_out.append(n)
            added += 1

    all_notes = matched_out + unmatched_out
    for idx, note in enumerate(all_notes, 1):
        note["note_id"] = f"note_{idx:04d}"

    papers_with_notes = len({n["matched_key"] for n in matched_out if n.get("matched_key")})
    return {
        "schemaVersion": "1.0",
        "stats": {
            "total": len(all_notes),
            "added": added,
            "matched": len(matched_out),
            "unmatched": len(unmatched_out),
            "papersWithNotes": papers_with_notes,
        },
        "notes": all_notes,
    }


def classify_note_dimensions(note: dict[str, Any]) -> list[str]:
    """Classify a note into zero or more structured evidence matrix dimensions."""
    tags_blob = " ".join(note.get("tags") or []).lower()
    section_blob = clean_text(note.get("section")).lower()
    comment_prefix = clean_text(note.get("comment"))[:24].lower()
    probe = f"{tags_blob} {section_blob} {comment_prefix}"

    dims: list[str] = []
    for dim, keywords in DIM_KEYWORDS.items():
        if any(kw in probe for kw in keywords):
            dims.append(dim)
    return dims


def format_note_citation(note: dict[str, Any], paper_ref_id: str) -> str:
    """Format a note with traceable [paper_ref_id | note_id | p.X] anchor."""
    nid = clean_text(note.get("note_id") or "note")
    page = clean_text(note.get("page"))
    anchor = f"[{paper_ref_id} | {nid}" + (f" | {page}]" if page else "]")
    quote = clean_text(note.get("quote"))
    comment = clean_text(note.get("comment"))
    if quote and comment:
        return f"{anchor} {quote} — {comment}"
    return f"{anchor} {quote or comment}"
