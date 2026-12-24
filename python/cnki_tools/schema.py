"""Canonical catalog schema, normalization, date parsing, and deduplicating merge helpers."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Optional

PUNCT_RE = re.compile(r"""[“”"'‘’《》【】\[\](){}<>—–\-:：;；,.，。!?！？+·/\\|_\s]+""")
SAFE_NAME_RE = re.compile(r"""[^0-9A-Za-z\u4e00-\u9fff._-]+""")
YEAR_FULL_RE = re.compile(r"(19|20)\d{2}")
DATE_YMD_RE = re.compile(r"((?:19|20)\d{2})\s*[-/\.年]\s*(\d{1,2})\s*[-/\.月]\s*(\d{1,2})")
DATE_YM_RE = re.compile(r"((?:19|20)\d{2})\s*[-/\.年]\s*(\d{1,2})")


def clean_text(value: Any) -> str:
    """Collapse repeated whitespace and strip ends."""
    if value is None:
        return ""
    if isinstance(value, (list, tuple)):
        return "; ".join(clean_text(v) for v in value if clean_text(v))
    return re.sub(r"\s+", " ", str(value)).strip()


def normalize_title(title: str) -> str:
    """Normalize a paper title for fuzzy-free equality matching."""
    return PUNCT_RE.sub("", clean_text(title).lower())


def normalize_journal_name(name: str) -> str:
    """Normalize journal name for matching (full-width parens/spaces/dashes/trailing dots)."""
    s = clean_text(name)
    s = s.replace("（", "(").replace("）", ")").replace("—", "-").replace("－", "-").replace("–", "-")
    s = re.sub(r"[.·。]+$", "", s)
    return re.sub(r"\s+", "", s)


def safe_filename_part(text: str, max_len: int = 60) -> str:
    """Create a filesystem-safe basename component."""
    cleaned = SAFE_NAME_RE.sub("_", clean_text(text)).strip("._-")
    if not cleaned:
        cleaned = "item"
    return cleaned[:max_len].rstrip("._-") or "item"


def split_authors(authors: Any) -> list[str]:
    """Split author field into a clean ordered list."""
    if isinstance(authors, (list, tuple)):
        return [clean_text(a) for a in authors if clean_text(a)]
    raw = clean_text(authors)
    if not raw:
        return []
    parts = re.split(r"[;；,，、]+", raw)
    return [clean_text(p) for p in parts if clean_text(p)]


def split_keywords(keywords: Any) -> list[str]:
    """Split keywords field into a deduplicated ordered list."""
    if isinstance(keywords, (list, tuple)):
        raw_list = [clean_text(k) for k in keywords]
    else:
        raw = clean_text(keywords)
        if not raw:
            return []
        raw_list = [clean_text(k) for k in re.split(r"[;；,，、/]+", raw)]
    out: list[str] = []
    seen: set[str] = set()
    for item in raw_list:
        if not item:
            continue
        key = item.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(item)
    return out


def parse_date_tuple(date_str: str) -> tuple[int, int, int]:
    """Parse common CNKI/citation date strings into (year, month, day)."""
    s = clean_text(date_str)
    if not s:
        return (0, 0, 0)
    m = DATE_YMD_RE.search(s)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return (y, mo, d)
        return (y, 0, 0)
    m = DATE_YM_RE.search(s)
    if m:
        y, mo = int(m.group(1)), int(m.group(2))
        if 1 <= mo <= 12:
            return (y, mo, 0)
        return (y, 0, 0)
    m = YEAR_FULL_RE.search(s)
    if m:
        return (int(m.group(0)), 0, 0)
    return (0, 0, 0)


def extract_year(date_str: str) -> int:
    return parse_date_tuple(date_str)[0]


def make_cnki_id(database: str, filename: str) -> Optional[str]:
    db = clean_text(database).upper()
    fn = clean_text(filename)
    if db and fn:
        return f"{db}:{fn}"
    return None


def normalize_entry(raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize a raw entry dict into canonical catalog entry shape."""
    cnki_obj = raw.get("cnki") if isinstance(raw.get("cnki"), dict) else {}
    db = clean_text(cnki_obj.get("database") or raw.get("database") or raw.get("dbname")).upper()
    fn = clean_text(cnki_obj.get("filename") or raw.get("filename"))

    raw_id = clean_text(raw.get("cnki_id") or raw.get("id"))
    if ":" in raw_id and not (db and fn):
        p_db, p_fn = raw_id.split(":", 1)
        db = db or clean_text(p_db).upper()
        fn = fn or clean_text(p_fn)
    cnki_id = make_cnki_id(db, fn) or (raw_id if raw_id else None)

    authors_list = split_authors(raw.get("authors") if raw.get("authors") is not None else raw.get("author"))
    author_str = "; ".join(authors_list) if authors_list else clean_text(raw.get("author"))

    journal = clean_text(raw.get("journal") or raw.get("source"))
    date = clean_text(raw.get("date") or raw.get("year"))
    data_type = clean_text(raw.get("type") or raw.get("dataType"))

    matched_raw = raw.get("matchedByKeywords")
    matched: list[str] = []
    if isinstance(matched_raw, (list, tuple)):
        for k in matched_raw:
            ck = clean_text(k)
            if ck and ck not in matched:
                matched.append(ck)
    elif clean_text(raw.get("matchedBy")):
        matched.append(clean_text(raw.get("matchedBy")))

    entry: dict[str, Any] = {
        "cnki_id": cnki_id,
        "id": cnki_id,
        "title": clean_text(raw.get("title")),
        "author": author_str,
        "authors": authors_list,
        "journal": journal,
        "source": journal,
        "date": date,
        "type": data_type,
        "dataType": data_type,
        "doi": clean_text(raw.get("doi")),
        "abstract": clean_text(raw.get("abstract")),
        "keywords": split_keywords(raw.get("keywords")),
        "institutions": split_authors(raw.get("institutions")),
        "fund": clean_text(raw.get("fund")),
        "volume": clean_text(raw.get("volume")),
        "issue": clean_text(raw.get("issue")),
        "pages": clean_text(raw.get("pages")),
        "cnki": {"database": db, "filename": fn},
        "detailUrl": clean_text(raw.get("detailUrl")),
        "sourcePageUrl": clean_text(raw.get("sourcePageUrl")),
        "matchedByKeywords": matched,
        "importSource": clean_text(raw.get("importSource")),
    }
    return entry


def canonical_key(entry: dict[str, Any]) -> str:
    """Stable deduplication key: prefers CNKI ID, then DOI, then title+firstAuthor+year."""
    cnki_obj = entry.get("cnki") if isinstance(entry.get("cnki"), dict) else {}
    cnki_id = clean_text(entry.get("cnki_id") or entry.get("id"))
    if cnki_id and ":" in cnki_id:
        db, fn = cnki_id.split(":", 1)
        if db and fn:
            return f"cnki::{db.upper()}:{fn}"
    db = clean_text(cnki_obj.get("database")).upper()
    fn = clean_text(cnki_obj.get("filename"))
    if db and fn:
        return f"cnki::{db}:{fn}"

    doi = clean_text(entry.get("doi")).lower()
    if doi:
        return f"doi::{doi}"

    title_norm = normalize_title(entry.get("title", ""))
    authors = split_authors(entry.get("authors") or entry.get("author"))
    first_author = normalize_title(authors[0]) if authors else ""
    year = extract_year(entry.get("date", ""))
    return f"title::{title_norm}|{first_author}|{year}"


def load_catalog(path: Path) -> dict[str, Any]:
    """Load catalog JSON, gracefully handling both object and top-level array shapes."""
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, list):
        entries = [normalize_entry(e) for e in data if isinstance(e, dict)]
        return {
            "schemaVersion": "1.0",
            "requestedKeywords": [],
            "keywordRuns": [],
            "entries": entries,
        }
    if isinstance(data, dict):
        raw_entries = data.get("entries", [])
        if not isinstance(raw_entries, list):
            raise ValueError(f"Catalog 'entries' must be a list in {path}")
        entries = [normalize_entry(e) for e in raw_entries if isinstance(e, dict)]
        req_kw = [clean_text(k) for k in data.get("requestedKeywords", data.get("keywords", [])) if clean_text(k)]
        kw_runs = data.get("keywordRuns", [])
        if not isinstance(kw_runs, list):
            kw_runs = []
        return {
            "schemaVersion": str(data.get("schemaVersion", "1.0")),
            "requestedKeywords": _unique_ordered(req_kw),
            "keywordRuns": kw_runs,
            "entries": entries,
        }
    raise ValueError(f"Unsupported catalog JSON root type: {type(data).__name__}")


def _unique_ordered(values: list[str]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for v in values:
        if not v or v in seen:
            continue
        seen.add(v)
        out.append(v)
    return out


def _pick_richer(existing: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    """Merge two entries for the same canonical paper without losing non-empty fields."""
    merged = dict(existing)
    scalar_fields = (
        "cnki_id",
        "id",
        "title",
        "author",
        "journal",
        "source",
        "date",
        "type",
        "dataType",
        "doi",
        "fund",
        "volume",
        "issue",
        "pages",
        "detailUrl",
        "sourcePageUrl",
        "importSource",
    )
    for field in scalar_fields:
        ev = clean_text(merged.get(field))
        iv = clean_text(incoming.get(field))
        if not ev and iv:
            merged[field] = iv
        elif field == "date" and iv:
            if parse_date_tuple(iv) > parse_date_tuple(ev):
                merged[field] = iv

    # Keep longer abstract
    ea = clean_text(merged.get("abstract"))
    ia = clean_text(incoming.get("abstract"))
    if len(ia) > len(ea):
        merged["abstract"] = ia

    # Merge list fields preserving order
    merged["authors"] = _unique_ordered(split_authors(merged.get("authors")) + split_authors(incoming.get("authors")))
    if merged["authors"] and not clean_text(merged.get("author")):
        merged["author"] = "; ".join(merged["authors"])
    merged["keywords"] = _unique_ordered(split_keywords(merged.get("keywords")) + split_keywords(incoming.get("keywords")))
    merged["institutions"] = _unique_ordered(
        split_authors(merged.get("institutions")) + split_authors(incoming.get("institutions"))
    )
    merged["matchedByKeywords"] = _unique_ordered(
        list(merged.get("matchedByKeywords") or []) + list(incoming.get("matchedByKeywords") or [])
    )

    e_cnki = merged.get("cnki") if isinstance(merged.get("cnki"), dict) else {}
    i_cnki = incoming.get("cnki") if isinstance(incoming.get("cnki"), dict) else {}
    db = clean_text(e_cnki.get("database") or i_cnki.get("database")).upper()
    fn = clean_text(e_cnki.get("filename") or i_cnki.get("filename"))
    merged["cnki"] = {"database": db, "filename": fn}
    if db and fn and not clean_text(merged.get("cnki_id")):
        cid = make_cnki_id(db, fn)
        merged["cnki_id"] = cid
        merged["id"] = cid

    return merged


def merge_catalogs(catalogs: list[dict[str, Any]]) -> dict[str, Any]:
    """Deduplicate and merge multiple catalog dicts preserving keyword coverage metadata."""
    by_key: dict[str, dict[str, Any]] = {}
    key_order: list[str] = []
    req_keywords: list[str] = []
    keyword_runs: list[dict[str, Any]] = []

    for cat in catalogs:
        for kw in cat.get("requestedKeywords", []):
            ck = clean_text(kw)
            if ck and ck not in req_keywords:
                req_keywords.append(ck)
        for run in cat.get("keywordRuns", []):
            if isinstance(run, dict):
                keyword_runs.append(dict(run))
                rkw = clean_text(run.get("keyword"))
                if rkw and rkw not in req_keywords:
                    req_keywords.append(rkw)
        for raw_entry in cat.get("entries", []):
            if not isinstance(raw_entry, dict):
                continue
            entry = normalize_entry(raw_entry)
            if not entry["title"]:
                continue
            key = canonical_key(entry)
            if key not in by_key:
                by_key[key] = entry
                key_order.append(key)
            else:
                by_key[key] = _pick_richer(by_key[key], entry)
            for mkw in entry.get("matchedByKeywords", []):
                if mkw and mkw not in req_keywords:
                    req_keywords.append(mkw)

    return {
        "schemaVersion": "1.0",
        "requestedKeywords": req_keywords,
        "keywordRuns": keyword_runs,
        "entries": [by_key[k] for k in key_order],
    }


def write_json_atomic(path: Path, data: Any) -> None:
    """Write JSON atomically via temp file + rename, creating parent directories."""
    import os

    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f".{path.name}.tmp.{os.getpid()}")
    tmp_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(path)
