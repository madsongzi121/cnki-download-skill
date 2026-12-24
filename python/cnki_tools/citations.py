"""Import official CNKI exported citation files (RefWorks, RIS, CSV, JSON) into canonical catalog format."""

from __future__ import annotations

import csv
import io
import re
from pathlib import Path
from typing import Any

from .schema import clean_text, load_catalog, normalize_entry, split_authors, split_keywords

REFWORKS_TYPE_MAP = {
    "journal article": "期刊",
    "journal": "期刊",
    "thesis": "学位论文",
    "dissertation": "博士",
    "master": "硕士",
    "conference proceedings": "会议",
    "conference paper": "会议",
    "book": "图书",
    "book section": "图书章节",
    "newspaper article": "报纸",
}

RIS_TYPE_MAP = {
    "JOUR": "期刊",
    "JFULL": "期刊",
    "THES": "学位论文",
    "CONF": "会议",
    "CPAPER": "会议",
    "BOOK": "图书",
    "CHAP": "图书章节",
    "NEWS": "报纸",
    "STD": "标准",
}

CSV_HEADER_ALIASES = {
    "title": ("题名", "标题", "篇名", "title"),
    "author": ("作者", "author", "authors"),
    "journal": ("来源", "期刊", "刊名", "文献来源", "journal", "source", "publication"),
    "date": ("发表时间", "发表日期", "出版时间", "年份", "年", "date", "year", "pubdate"),
    "type": ("类型", "文献类型", "数据库", "type", "datatype", "source_type"),
    "abstract": ("摘要", "abstract", "summary"),
    "keywords": ("关键词", "keyword", "keywords"),
    "doi": ("doi", "DOI"),
    "institutions": ("单位", "机构", "作者单位", "affiliation", "institutions"),
    "fund": ("基金", "fund", "funding"),
    "volume": ("卷", "volume"),
    "issue": ("期", "issue"),
    "pages": ("页码", "pages"),
    "cnki_id": ("cnki_id", "id", "记录id"),
    "detailUrl": ("detailurl", "链接", "网址", "url", "detail_url"),
}

NOTEEXPRESS_TYPE_MAP = {
    "journal article": "期刊",
    "journal": "期刊",
    "thesis": "学位论文",
    "dissertation": "博士",
    "master": "硕士",
    "conference proceedings": "会议",
    "conference paper": "会议",
    "book": "图书",
    "book section": "图书章节",
    "newspaper article": "报纸",
}

ENDNOTE_TYPE_MAP = {
    "journal article": "期刊",
    "thesis": "学位论文",
    "conference proceedings": "会议",
    "conference paper": "会议",
    "book": "图书",
    "book section": "图书章节",
    "newspaper article": "报纸",
}


def _read_text_with_fallback(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def parse_refworks(text: str) -> list[dict[str, Any]]:
    """Parse CNKI RefWorks exported text (RT / T1 / A1 / JF / YR / AB / K1 / DO / AD / VO / IS / SP / OP / UL)."""
    records: list[dict[str, Any]] = []
    cur: dict[str, list[str]] = {}

    def flush() -> None:
        if not cur:
            return
        title = clean_text(" ".join(cur.get("T1", [])))
        if not title:
            cur.clear()
            return
        rt_raw = clean_text(" ".join(cur.get("RT", []))).lower()
        doc_type = REFWORKS_TYPE_MAP.get(rt_raw, clean_text(" ".join(cur.get("RT", []))))
        authors = split_authors(cur.get("A1", []))
        yr = clean_text(" ".join(cur.get("YR", [])))
        fd = clean_text(" ".join(cur.get("FD", [])))
        date = fd if fd else yr
        sp = clean_text(" ".join(cur.get("SP", [])))
        op = clean_text(" ".join(cur.get("OP", [])))
        pages = f"{sp}-{op}" if sp and op else (sp or op)
        entry = normalize_entry(
            {
                "title": title,
                "authors": authors,
                "journal": clean_text(" ".join(cur.get("JF", []) or cur.get("JO", []))),
                "date": date,
                "type": doc_type,
                "abstract": clean_text(" ".join(cur.get("AB", []))),
                "keywords": split_keywords(cur.get("K1", [])),
                "doi": clean_text(" ".join(cur.get("DO", []))),
                "institutions": split_authors(cur.get("AD", [])),
                "volume": clean_text(" ".join(cur.get("VO", []))),
                "issue": clean_text(" ".join(cur.get("IS", []))),
                "pages": pages,
                "detailUrl": clean_text(" ".join(cur.get("UL", []))),
                "importSource": "refworks",
            }
        )
        records.append(entry)
        cur.clear()

    tag_re = re.compile(r"^([A-Z][A-Z0-9])\s+(.*)$")
    for line in text.splitlines():
        stripped = line.rstrip("\r\n")
        if not stripped.strip():
            flush()
            continue
        m = tag_re.match(stripped)
        if m:
            tag, val = m.group(1), m.group(2).strip()
            if tag == "RT" and cur:
                flush()
            cur.setdefault(tag, []).append(val)
        elif cur:
            # Continuation line appended to last tag
            last_tag = next(reversed(cur))
            cur[last_tag][-1] = f"{cur[last_tag][-1]} {stripped.strip()}".strip()
    flush()
    return records


def parse_ris(text: str) -> list[dict[str, Any]]:
    """Parse standard RIS citation text."""
    records: list[dict[str, Any]] = []
    cur: dict[str, list[str]] = {}

    def flush() -> None:
        if not cur:
            return
        title = clean_text(" ".join(cur.get("TI", []) or cur.get("T1", [])))
        if not title:
            cur.clear()
            return
        ty = clean_text(" ".join(cur.get("TY", []))).upper()
        doc_type = RIS_TYPE_MAP.get(ty, ty)
        authors = split_authors(cur.get("AU", []) or cur.get("A1", []))
        sp = clean_text(" ".join(cur.get("SP", [])))
        ep = clean_text(" ".join(cur.get("EP", [])))
        pages = f"{sp}-{ep}" if sp and ep else (sp or ep)
        date = clean_text(" ".join(cur.get("DA", []) or cur.get("PY", [])))
        entry = normalize_entry(
            {
                "title": title,
                "authors": authors,
                "journal": clean_text(" ".join(cur.get("JO", []) or cur.get("JF", []) or cur.get("T2", []))),
                "date": date,
                "type": doc_type,
                "abstract": clean_text(" ".join(cur.get("AB", []) or cur.get("N2", []))),
                "keywords": split_keywords(cur.get("KW", [])),
                "doi": clean_text(" ".join(cur.get("DO", []))),
                "institutions": split_authors(cur.get("AD", [])),
                "volume": clean_text(" ".join(cur.get("VL", []))),
                "issue": clean_text(" ".join(cur.get("IS", []))),
                "pages": pages,
                "detailUrl": clean_text(" ".join(cur.get("UR", []))),
                "importSource": "ris",
            }
        )
        records.append(entry)
        cur.clear()

    tag_re = re.compile(r"^([A-Z0-9]{2})\s*-\s*(.*)$")
    for line in text.splitlines():
        m = tag_re.match(line.rstrip("\r\n"))
        if not m:
            continue
        tag, val = m.group(1), m.group(2).strip()
        if tag == "ER":
            flush()
            continue
        if tag == "TY" and cur:
            flush()
        cur.setdefault(tag, []).append(val)
    flush()
    return records


def parse_csv_citations(text: str) -> list[dict[str, Any]]:
    """Parse CNKI/generic CSV table into canonical catalog entries."""
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        return []
    col_map: dict[str, str] = {}
    lowered = {f.strip().lower(): f for f in reader.fieldnames if f}
    for canonical, aliases in CSV_HEADER_ALIASES.items():
        for alias in aliases:
            key = alias.lower()
            if key in lowered:
                col_map[canonical] = lowered[key]
                break

    records: list[dict[str, Any]] = []
    for row in reader:
        raw: dict[str, Any] = {"importSource": "csv"}
        for canonical, col_name in col_map.items():
            raw[canonical] = row.get(col_name, "")
        entry = normalize_entry(raw)
        if entry["title"]:
            records.append(entry)
    return records


def parse_noteexpress(text: str) -> list[dict[str, Any]]:
    """Parse CNKI NoteExpress exported text ({Reference Type}, {Title}, {Author}, ...)."""
    records: list[dict[str, Any]] = []
    cur: dict[str, list[str]] = {}

    def flush() -> None:
        if not cur:
            return
        title = clean_text(" ".join(cur.get("title", [])))
        if not title:
            cur.clear()
            return
        rt_raw = clean_text(" ".join(cur.get("reference type", []))).lower()
        doc_type = NOTEEXPRESS_TYPE_MAP.get(rt_raw, clean_text(" ".join(cur.get("reference type", []))))
        entry = normalize_entry(
            {
                "title": title,
                "authors": split_authors(cur.get("author", [])),
                "journal": clean_text(" ".join(cur.get("journal", []) or cur.get("secondary title", []))),
                "date": clean_text(" ".join(cur.get("date", []) or cur.get("year", []))),
                "type": doc_type,
                "abstract": clean_text(" ".join(cur.get("abstract", []))),
                "keywords": split_keywords(cur.get("keywords", [])),
                "doi": clean_text(" ".join(cur.get("doi", []))),
                "institutions": split_authors(cur.get("author address", [])),
                "volume": clean_text(" ".join(cur.get("volume", []))),
                "issue": clean_text(" ".join(cur.get("issue", []))),
                "pages": clean_text(" ".join(cur.get("pages", []))),
                "detailUrl": clean_text(" ".join(cur.get("url", []))),
                "importSource": "noteexpress",
            }
        )
        records.append(entry)
        cur.clear()

    tag_re = re.compile(r"^\{([^}]+)\}:\s*(.*)$")
    for line in text.splitlines():
        stripped = line.rstrip("\r\n")
        if not stripped.strip():
            flush()
            continue
        m = tag_re.match(stripped)
        if m:
            tag = clean_text(m.group(1)).lower()
            val = m.group(2).strip()
            if tag == "reference type" and cur:
                flush()
            cur.setdefault(tag, []).append(val)
        elif cur:
            last_tag = next(reversed(cur))
            cur[last_tag][-1] = f"{cur[last_tag][-1]} {stripped.strip()}".strip()
    flush()
    return records


def parse_endnote(text: str) -> list[dict[str, Any]]:
    """Parse EndNote tagged export text (%0, %T, %A, %J, %D, %V, %N, %P, %X, %K, %R, %+, %U)."""
    records: list[dict[str, Any]] = []
    cur: dict[str, list[str]] = {}

    def flush() -> None:
        if not cur:
            return
        title = clean_text(" ".join(cur.get("T", [])))
        if not title:
            cur.clear()
            return
        rt_raw = clean_text(" ".join(cur.get("0", []))).lower()
        doc_type = ENDNOTE_TYPE_MAP.get(rt_raw, clean_text(" ".join(cur.get("0", []))))
        entry = normalize_entry(
            {
                "title": title,
                "authors": split_authors(cur.get("A", [])),
                "journal": clean_text(" ".join(cur.get("J", []) or cur.get("B", []))),
                "date": clean_text(" ".join(cur.get("D", []))),
                "type": doc_type,
                "abstract": clean_text(" ".join(cur.get("X", []))),
                "keywords": split_keywords(cur.get("K", [])),
                "doi": clean_text(" ".join(cur.get("R", []))),
                "institutions": split_authors(cur.get("+", [])),
                "volume": clean_text(" ".join(cur.get("V", []))),
                "issue": clean_text(" ".join(cur.get("N", []))),
                "pages": clean_text(" ".join(cur.get("P", []))),
                "detailUrl": clean_text(" ".join(cur.get("U", []))),
                "importSource": "endnote",
            }
        )
        records.append(entry)
        cur.clear()

    tag_re = re.compile(r"^%([0-9A-Za-z+])\s+(.*)$")
    for line in text.splitlines():
        stripped = line.rstrip("\r\n")
        if not stripped.strip():
            flush()
            continue
        m = tag_re.match(stripped)
        if m:
            tag, val = m.group(1), m.group(2).strip()
            if tag == "0" and cur:
                flush()
            cur.setdefault(tag, []).append(val)
        elif cur:
            last_tag = next(reversed(cur))
            cur[last_tag][-1] = f"{cur[last_tag][-1]} {stripped.strip()}".strip()
    flush()
    return records


def _map_header_columns(headers: list[str]) -> dict[str, int]:
    col_map: dict[str, int] = {}
    lowered = {clean_text(h).lower(): idx for idx, h in enumerate(headers) if clean_text(h)}
    for canonical, aliases in CSV_HEADER_ALIASES.items():
        for alias in aliases:
            key = alias.lower()
            if key in lowered:
                col_map[canonical] = lowered[key]
                break
    return col_map


def parse_xlsx_citations(path: Path) -> list[dict[str, Any]]:
    """Parse CNKI/generic Excel (.xlsx) export table into canonical catalog entries."""
    try:
        import openpyxl  # type: ignore
    except ImportError as exc:
        raise RuntimeError("导入 .xlsx 题录需要安装 openpyxl：pip install openpyxl") from exc

    wb = openpyxl.load_workbook(str(path), read_only=True, data_only=True)
    try:
        ws = None
        for sheet in wb.worksheets:
            if sheet.max_row and sheet.max_row > 1:
                ws = sheet
                break
        if ws is None:
            return []
        rows_iter = ws.iter_rows(values_only=True)
        headers_raw = next(rows_iter, None)
        if not headers_raw:
            return []
        headers = [clean_text(h) for h in headers_raw]
        col_map = _map_header_columns(headers)
        if "title" not in col_map:
            # Try scanning second row as header in case CNKI added a title banner row
            second_raw = next(rows_iter, None)
            if second_raw:
                headers = [clean_text(h) for h in second_raw]
                col_map = _map_header_columns(headers)
        records: list[dict[str, Any]] = []
        for row in rows_iter:
            if not row:
                continue
            raw: dict[str, Any] = {"importSource": "xlsx"}
            for canonical, idx in col_map.items():
                val = row[idx] if idx < len(row) else ""
                raw[canonical] = "" if val is None else str(val)
            entry = normalize_entry(raw)
            if entry["title"]:
                records.append(entry)
        return records
    finally:
        wb.close()


def detect_format(path: Path, text: str) -> str:
    ext = path.suffix.lower()
    if ext == ".json":
        return "json"
    if ext == ".xlsx":
        return "xlsx"
    if ext == ".ris":
        return "ris"
    if ext == ".csv":
        return "csv"
    if ext in (".txt", ".ref", ".enw", ".net"):
        if re.search(r"^\{Reference Type\}:\s*", text, re.MULTILINE | re.IGNORECASE) or re.search(
            r"^\{Title\}:\s*", text, re.MULTILINE | re.IGNORECASE
        ):
            return "noteexpress"
        if re.search(r"^%[0T]\s+", text, re.MULTILINE):
            return "endnote"
        if re.search(r"^TY\s*-\s*", text, re.MULTILINE):
            return "ris"
        if re.search(r"^RT\s+", text, re.MULTILINE) or re.search(r"^T1\s+", text, re.MULTILINE):
            return "refworks"
    if re.search(r"^\{Reference Type\}:\s*", text, re.MULTILINE | re.IGNORECASE):
        return "noteexpress"
    if re.search(r"^%0\s+", text, re.MULTILINE) and re.search(r"^%T\s+", text, re.MULTILINE):
        return "endnote"
    if re.search(r"^TY\s*-\s*", text, re.MULTILINE) and re.search(r"^ER\s*-\s*", text, re.MULTILINE):
        return "ris"
    if re.search(r"^RT\s+", text, re.MULTILINE) or re.search(r"^T1\s+", text, re.MULTILINE):
        return "refworks"
    return "csv"


def import_citation_file(path: Path, fmt: str = "auto") -> dict[str, Any]:
    """Import a citation file (RefWorks / RIS / NoteExpress / EndNote / CSV / XLSX / JSON) into a catalog dict."""
    if not path.exists():
        raise FileNotFoundError(f"Citation file not found: {path}")
    if fmt == "json" or (fmt == "auto" and path.suffix.lower() == ".json"):
        return load_catalog(path)
    if fmt == "xlsx" or (fmt == "auto" and path.suffix.lower() == ".xlsx"):
        entries = parse_xlsx_citations(path)
        return {
            "schemaVersion": "1.0",
            "requestedKeywords": [],
            "keywordRuns": [],
            "entries": entries,
            "importInfo": {"file": str(path), "format": "xlsx", "importedCount": len(entries)},
        }

    text = _read_text_with_fallback(path)
    chosen = detect_format(path, text) if fmt == "auto" else fmt.lower()
    if chosen == "refworks":
        entries = parse_refworks(text)
    elif chosen == "ris":
        entries = parse_ris(text)
    elif chosen == "noteexpress":
        entries = parse_noteexpress(text)
    elif chosen == "endnote":
        entries = parse_endnote(text)
    elif chosen == "csv":
        entries = parse_csv_citations(text)
    else:
        raise ValueError(f"Unsupported citation format: {chosen}")

    return {
        "schemaVersion": "1.0",
        "requestedKeywords": [],
        "keywordRuns": [],
        "entries": entries,
        "importInfo": {"file": str(path), "format": chosen, "importedCount": len(entries)},
    }
