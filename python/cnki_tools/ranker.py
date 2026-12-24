"""Configurable journal-tier ranking, relevance scoring, and multi-format export."""

from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Any, Optional

from .schema import (
    clean_text,
    extract_year,
    normalize_journal_name,
    normalize_title,
    parse_date_tuple,
    split_authors,
    split_keywords,
)

TIER_NAMES = {
    0: "一、核心期刊",
    1: "二、非核心期刊",
    2: "三、硕博论文与会议",
    3: "四、其他",
}


def load_core_journals(default_path: Optional[Path] = None, extra_path: Optional[Path] = None) -> dict[str, dict[str, Any]]:
    """Load core journal registry JSON and optionally merge an extra JSON or CSV override."""
    merged: dict[str, dict[str, Any]] = {}

    def load_one(p: Path) -> None:
        if not p.exists():
            raise FileNotFoundError(f"Journals file not found: {p}")
        if p.suffix.lower() == ".csv":
            with p.open("r", encoding="utf-8-sig") as f:
                reader = csv.DictReader(f)
                for row in reader:
                    name = clean_text(row.get("journal") or row.get("期刊") or row.get("name") or "")
                    if not name:
                        continue
                    raw_tiers = clean_text(row.get("tiers") or row.get("级别") or row.get("tier") or "自定义核心")
                    tiers = [t.strip() for t in raw_tiers.replace(";", "/").replace(",", "/").split("/") if t.strip()]
                    raw_disc = clean_text(row.get("disciplines") or row.get("学科") or "")
                    discs = [d.strip() for d in raw_disc.replace(";", ",").split(",") if d.strip()]
                    merged[normalize_journal_name(name)] = {
                        "name": name,
                        "tiers": tiers,
                        "disciplines": discs,
                    }
            return

        data = json.loads(p.read_text(encoding="utf-8"))
        journals_map = data.get("journals", data) if isinstance(data, dict) else {}
        if not isinstance(journals_map, dict):
            raise ValueError(f"Invalid journals JSON format in {p}")
        for name, meta in journals_map.items():
            key = normalize_journal_name(name)
            if not key:
                continue
            if isinstance(meta, str):
                tiers = [t.strip() for t in meta.split("/") if t.strip()]
                discs = []
            elif isinstance(meta, dict):
                tiers_raw = meta.get("tiers", [])
                tiers = [clean_text(t) for t in tiers_raw if clean_text(t)] if isinstance(tiers_raw, list) else []
                discs_raw = meta.get("disciplines", [])
                discs = [clean_text(d) for d in discs_raw if clean_text(d)] if isinstance(discs_raw, list) else []
            else:
                tiers = []
                discs = []
            merged[key] = {"name": clean_text(name), "tiers": tiers, "disciplines": discs}

    if default_path is not None and default_path.exists():
        load_one(default_path)
    if extra_path is not None:
        load_one(extra_path)
    return merged


def lookup_core_label(journal_name: str, core_journals: dict[str, dict[str, Any]]) -> str:
    key = normalize_journal_name(journal_name)
    if not key:
        return ""
    meta = core_journals.get(key)
    if not meta and key.endswith("(中英文)"):
        meta = core_journals.get(key[: -len("(中英文)")])
    if not meta:
        return ""
    tiers = meta.get("tiers", [])
    return "/".join(tiers) if tiers else "核心期刊"


def compute_relevance(entry: dict[str, Any], topic_groups: list[list[str]]) -> tuple[int, list[str]]:
    """Compute relevance score dynamically from configured topic word groups.

    Each group contributes 1 point if any term matches title/keywords/abstract (bonus +1 if matched in title).
    If no topic groups are configured, returns (0, []).
    """
    if not topic_groups:
        return (0, [])
    title_l = clean_text(entry.get("title")).lower()
    kw_l = " ".join(split_keywords(entry.get("keywords"))).lower()
    abs_l = clean_text(entry.get("abstract")).lower()
    full_l = f"{title_l}\n{kw_l}\n{abs_l}"

    score = 0
    matched_terms: list[str] = []
    for group in topic_groups:
        group_hit = False
        title_hit = False
        for term in group:
            t = clean_text(term).lower()
            if not t:
                continue
            if t in full_l:
                group_hit = True
                if term not in matched_terms:
                    matched_terms.append(term)
                if t in title_l:
                    title_hit = True
        if group_hit:
            score += 2 if title_hit else 1
    return (score, matched_terms)


def assign_tier(entry: dict[str, Any], core_journals: dict[str, dict[str, Any]]) -> tuple[int, str, str]:
    """Return (tier_index, tier_label, core_label)."""
    doc_type = clean_text(entry.get("type") or entry.get("dataType"))
    journal = clean_text(entry.get("journal") or entry.get("source"))
    core_label = lookup_core_label(journal, core_journals)

    if doc_type in ("硕士", "博士", "学位论文") or "会议" in doc_type:
        return (2, "硕博论文与会议", "")
    if core_label:
        return (0, "核心期刊", core_label)
    if doc_type in ("期刊", "特色期刊", "网络首发", "学术期刊"):
        return (1, "非核心期刊", "")
    # Fallback: if journal is present and doc_type is empty, treat as non-core journal
    if journal and not doc_type:
        return (1, "非核心期刊", "")
    return (3, "其他", "")


def rank_entries(
    entries: list[dict[str, Any]],
    core_journals: dict[str, dict[str, Any]],
    topic_groups: Optional[list[list[str]]] = None,
    core_only: bool = False,
    min_year: Optional[int] = None,
    limit: Optional[int] = None,
) -> list[dict[str, Any]]:
    """Rank entries: tier asc -> relevance desc -> date desc (newest first) -> normalized title asc."""
    groups = topic_groups or []
    enriched: list[tuple[tuple[Any, ...], dict[str, Any]]] = []

    for e in entries:
        tier_idx, tier_label, core_label = assign_tier(e, core_journals)
        if core_only and tier_idx != 0:
            continue
        year, month, day = parse_date_tuple(e.get("date", ""))
        if min_year is not None and (year == 0 or year < min_year):
            continue
        rel_score, matched_terms = compute_relevance(e, groups)
        item = dict(e)
        item["tier"] = tier_idx
        item["tierLabel"] = tier_label
        item["coreLabel"] = core_label
        item["isCore"] = tier_idx == 0
        item["relevanceScore"] = rel_score
        item["matchedTopicTerms"] = matched_terms
        key = (tier_idx, -rel_score, -year, -month, -day, normalize_title(item.get("title", "")))
        enriched.append((key, item))

    enriched.sort(key=lambda pair: pair[0])
    ranked = [item for _, item in enriched]
    if limit is not None and limit >= 0:
        ranked = ranked[:limit]
    return ranked


def escape_md_cell(text: Any) -> str:
    """Escape pipe characters and newlines so Markdown tables never break."""
    s = clean_text(text)
    return s.replace("|", "\\|")


def render_markdown(ranked: list[dict[str, Any]], title: str = "论文清单") -> str:
    lines = [
        f"# {title}（共 {len(ranked)} 篇）",
        "",
        "排序规则：核心期刊 → 非核心期刊 → 硕博论文与会议 → 其他；同层按主题贴合度降序、发表时间**倒序（越新越前）**。",
        "",
    ]
    if not ranked:
        lines.append("> 暂无符合条件的文献记录。")
        return "\n".join(lines) + "\n"

    cur_tier: Optional[int] = None
    for idx, e in enumerate(ranked, 1):
        t = int(e.get("tier", 3))
        if t != cur_tier:
            cur_tier = t
            lines.append(f"\n## {TIER_NAMES.get(t, '四、其他')}\n")
            lines.append("| # | CNKI ID | 题名 | 作者 | 期刊/来源 | 发表时间 | 类型 | 核心级别 | 贴合分 |")
            lines.append("|---|---|---|---|---|---|---|---|---|")
        cid = escape_md_cell(e.get("cnki_id") or e.get("id") or "-")
        etitle = escape_md_cell(e.get("title", ""))
        authors = escape_md_cell(e.get("author") or "; ".join(split_authors(e.get("authors"))))
        journal = escape_md_cell(e.get("journal", ""))
        date = escape_md_cell(e.get("date", ""))
        dtype = escape_md_cell(e.get("type", ""))
        core = escape_md_cell(e.get("coreLabel") or "否")
        score = str(e.get("relevanceScore", 0))
        lines.append(f"| {idx} | {cid} | {etitle} | {authors} | {journal} | {date} | {dtype} | {core} | {score} |")

    return "\n".join(lines) + "\n"


def write_csv(ranked: list[dict[str, Any]], out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fields = [
        "rank",
        "cnki_id",
        "title",
        "authors",
        "journal",
        "date",
        "type",
        "tierLabel",
        "coreLabel",
        "relevanceScore",
        "doi",
        "keywords",
        "abstract",
        "detailUrl",
        "matchedByKeywords",
    ]
    with out_path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        for idx, e in enumerate(ranked, 1):
            writer.writerow(
                {
                    "rank": idx,
                    "cnki_id": e.get("cnki_id") or "",
                    "title": e.get("title") or "",
                    "authors": "; ".join(split_authors(e.get("authors") or e.get("author"))),
                    "journal": e.get("journal") or "",
                    "date": e.get("date") or "",
                    "type": e.get("type") or "",
                    "tierLabel": e.get("tierLabel") or "",
                    "coreLabel": e.get("coreLabel") or "否",
                    "relevanceScore": e.get("relevanceScore", 0),
                    "doi": e.get("doi") or "",
                    "keywords": "; ".join(split_keywords(e.get("keywords"))),
                    "abstract": e.get("abstract") or "",
                    "detailUrl": e.get("detailUrl") or "",
                    "matchedByKeywords": "; ".join(e.get("matchedByKeywords") or []),
                }
            )


def render_bibtex(entries: list[dict[str, Any]]) -> str:
    blocks: list[str] = []
    used_keys: set[str] = set()
    for idx, e in enumerate(entries, 1):
        year = extract_year(e.get("date", "")) or 0
        raw_id = clean_text(e.get("cnki_id") or e.get("id") or f"paper{idx}")
        base_key = "".join(ch if ch.isalnum() else "_" for ch in raw_id).strip("_") or f"paper{idx}"
        key = base_key
        suffix = 2
        while key in used_keys:
            key = f"{base_key}_{suffix}"
            suffix += 1
        used_keys.add(key)

        dtype = clean_text(e.get("type"))
        entry_type = "article"
        if dtype in ("硕士", "学位论文"):
            entry_type = "mastersthesis"
        elif dtype == "博士":
            entry_type = "phdthesis"
        elif "会议" in dtype:
            entry_type = "inproceedings"

        authors = " and ".join(split_authors(e.get("authors") or e.get("author")))
        fields: list[tuple[str, str]] = [("title", clean_text(e.get("title")))]
        if authors:
            fields.append(("author", authors))
        if year:
            fields.append(("year", str(year)))
        journal = clean_text(e.get("journal"))
        if journal:
            field_name = "journal" if entry_type == "article" else ("school" if "thesis" in entry_type else "booktitle")
            fields.append((field_name, journal))
        for k in ("volume", "issue", "pages", "doi"):
            val = clean_text(e.get(k))
            if val:
                fields.append(("number" if k == "issue" else k, val))
        kws = split_keywords(e.get("keywords"))
        if kws:
            fields.append(("keywords", ", ".join(kws)))
        body = ",\n".join(f"  {k} = {{{v}}}" for k, v in fields if v)
        blocks.append(f"@{entry_type}{{{key},\n{body}\n}}")
    return "\n\n".join(blocks) + ("\n" if blocks else "")


def render_ris(entries: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    for e in entries:
        dtype = clean_text(e.get("type"))
        ty = "JOUR"
        if dtype in ("硕士", "博士", "学位论文"):
            ty = "THES"
        elif "会议" in dtype:
            ty = "CONF"
        lines.append(f"TY  - {ty}")
        if clean_text(e.get("title")):
            lines.append(f"TI  - {clean_text(e.get('title'))}")
        for a in split_authors(e.get("authors") or e.get("author")):
            lines.append(f"AU  - {a}")
        if clean_text(e.get("journal")):
            lines.append(f"JO  - {clean_text(e.get('journal'))}")
        year = extract_year(e.get("date", ""))
        if year:
            lines.append(f"PY  - {year}")
        if clean_text(e.get("date")):
            lines.append(f"DA  - {clean_text(e.get('date'))}")
        if clean_text(e.get("doi")):
            lines.append(f"DO  - {clean_text(e.get('doi'))}")
        if clean_text(e.get("abstract")):
            lines.append(f"AB  - {clean_text(e.get('abstract'))}")
        for kw in split_keywords(e.get("keywords")):
            lines.append(f"KW  - {kw}")
        if clean_text(e.get("detailUrl")):
            lines.append(f"UR  - {clean_text(e.get('detailUrl'))}")
        lines.append("ER  - \n")
    return "\n".join(lines)


def render_refworks(entries: list[dict[str, Any]]) -> str:
    """Render standard RefWorks text compatible with CNKI E-Study import."""
    blocks: list[str] = []
    for e in entries:
        dtype = clean_text(e.get("type"))
        rt = "Journal Article"
        if dtype == "博士":
            rt = "Dissertation"
        elif dtype in ("硕士", "学位论文"):
            rt = "Thesis"
        elif "会议" in dtype:
            rt = "Conference Paper"
        elif dtype == "图书":
            rt = "Book"
        elif dtype == "图书章节":
            rt = "Book Section"
        elif dtype == "报纸":
            rt = "Newspaper Article"

        lines: list[str] = [f"RT {rt}"]
        if clean_text(e.get("title")):
            lines.append(f"T1 {clean_text(e.get('title'))}")
        for a in split_authors(e.get("authors") or e.get("author")):
            lines.append(f"A1 {a}")
        if clean_text(e.get("journal")):
            lines.append(f"JF {clean_text(e.get('journal'))}")
        year = extract_year(e.get("date", ""))
        if year:
            lines.append(f"YR {year}")
        if clean_text(e.get("date")):
            lines.append(f"FD {clean_text(e.get('date'))}")
        if clean_text(e.get("volume")):
            lines.append(f"VO {clean_text(e.get('volume'))}")
        if clean_text(e.get("issue")):
            lines.append(f"IS {clean_text(e.get('issue'))}")
        pages = clean_text(e.get("pages"))
        if pages:
            if "-" in pages:
                sp, op = pages.split("-", 1)
                if sp.strip():
                    lines.append(f"SP {sp.strip()}")
                if op.strip():
                    lines.append(f"OP {op.strip()}")
            else:
                lines.append(f"SP {pages}")
        if clean_text(e.get("abstract")):
            lines.append(f"AB {clean_text(e.get('abstract'))}")
        kws = split_keywords(e.get("keywords"))
        if kws:
            lines.append(f"K1 {'; '.join(kws)}")
        if clean_text(e.get("doi")):
            lines.append(f"DO {clean_text(e.get('doi'))}")
        insts = split_authors(e.get("institutions"))
        if insts:
            lines.append(f"AD {'; '.join(insts)}")
        if clean_text(e.get("detailUrl")):
            lines.append(f"UL {clean_text(e.get('detailUrl'))}")
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks) + ("\n" if blocks else "")


def build_download_queue(ranked: list[dict[str, Any]]) -> dict[str, Any]:
    """Build structured download queue retaining stable CNKI IDs and detail URLs."""
    items: list[dict[str, Any]] = []
    for idx, e in enumerate(ranked, 1):
        items.append(
            {
                "rank": idx,
                "cnki_id": e.get("cnki_id") or e.get("id") or None,
                "title": clean_text(e.get("title")),
                "author": clean_text(e.get("author")),
                "authors": split_authors(e.get("authors") or e.get("author")),
                "journal": clean_text(e.get("journal")),
                "date": clean_text(e.get("date")),
                "type": clean_text(e.get("type")),
                "tier": e.get("tier", 3),
                "coreLabel": e.get("coreLabel") or "",
                "detailUrl": clean_text(e.get("detailUrl")),
                "doi": clean_text(e.get("doi")),
                "abstract": clean_text(e.get("abstract")),
                "keywords": split_keywords(e.get("keywords")),
            }
        )
    return {"schemaVersion": "1.0", "count": len(items), "items": items}
