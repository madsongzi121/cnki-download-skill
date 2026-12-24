"""Generate structured literature review preparation bundles from project manifest and E-Study notes."""

from __future__ import annotations

import csv
import json
from collections import defaultdict
from pathlib import Path
from typing import Any, Optional

from .estudy_notes import classify_note_dimensions, format_note_citation
from .ranker import render_bibtex
from .schema import canonical_key, clean_text, extract_year, normalize_title, safe_filename_part, split_authors, split_keywords


def _gbt7714_line(idx: int, item: dict[str, Any]) -> str:
    authors = split_authors(item.get("authors") or item.get("author"))
    if len(authors) > 3:
        author_str = ", ".join(authors[:3]) + ", 等"
    elif authors:
        author_str = ", ".join(authors)
    else:
        author_str = "[作者不详]"

    title = clean_text(item.get("title") or "无题")
    dtype = clean_text(item.get("type"))
    journal = clean_text(item.get("journal"))
    year = extract_year(item.get("date", ""))
    year_str = str(year) if year else "[出版年不详]"
    vol = clean_text(item.get("volume"))
    issue = clean_text(item.get("issue"))
    pages = clean_text(item.get("pages"))

    if dtype in ("硕士", "博士", "学位论文"):
        loc = journal or "[保存地不详]"
        return f"[{idx}] {author_str}. {title}[D]. {loc}, {year_str}."
    if "会议" in dtype:
        conf = journal or "[会议论文集不详]"
        pg = f": {pages}" if pages else ""
        return f"[{idx}] {author_str}. {title}[C]//{conf}, {year_str}{pg}."
    if dtype in ("图书章节", "章节"):
        src = journal or "[出版物不详]"
        return f"[{idx}] {author_str}. {title}[M]//{src}, {year_str}."
    src = journal or "[刊名不详]"
    vi = ""
    if vol and issue:
        vi = f", {vol}({issue})"
    elif vol:
        vi = f", {vol}"
    elif issue:
        vi = f"({issue})"
    pg = f": {pages}" if pages else ""
    return f"[{idx}] {author_str}. {title}[J]. {src}, {year_str}{vi}{pg}."


def _paper_ref_id(item: dict[str, Any], fallback_idx: int) -> str:
    cid = clean_text(item.get("cnki_id") or item.get("id"))
    if cid:
        return cid
    doi = clean_text(item.get("doi"))
    if doi:
        return f"doi:{doi}"
    return f"paper_{fallback_idx}"


def _build_note_index(
    manifest_items: list[dict[str, Any]],
    notes_data: Optional[dict[str, Any]],
) -> tuple[dict[int, list[dict[str, Any]]], list[dict[str, Any]]]:
    """Attach matched notes to manifest_items by index; collect unmatched notes."""
    notes_by_idx: dict[int, list[dict[str, Any]]] = defaultdict(list)
    unmatched: list[dict[str, Any]] = []
    if not notes_data:
        return notes_by_idx, unmatched

    raw_notes = notes_data.get("notes", []) if isinstance(notes_data, dict) else (notes_data if isinstance(notes_data, list) else [])
    key_to_idx: dict[str, int] = {}
    title_to_idx: dict[str, int] = {}
    for idx, item in enumerate(manifest_items):
        cid = clean_text(item.get("cnki_id") or item.get("id"))
        if cid:
            key_to_idx[cid] = idx
            key_to_idx[cid.upper()] = idx
        doi = clean_text(item.get("doi")).lower()
        if doi:
            key_to_idx[f"doi::{doi}"] = idx
        tn = normalize_title(item.get("title", ""))
        if tn:
            key_to_idx[f"title::{tn}"] = idx
            if tn not in title_to_idx:
                title_to_idx[tn] = idx

    for note in raw_notes:
        if not isinstance(note, dict):
            continue
        mkey = clean_text(note.get("matched_key"))
        method = clean_text(note.get("match_method"))
        target_idx: Optional[int] = None
        if method != "unmatched" and mkey:
            target_idx = key_to_idx.get(mkey)
            if target_idx is None:
                target_idx = key_to_idx.get(mkey.upper())
        if target_idx is None and method != "unmatched":
            cid = clean_text(note.get("cnki_id")).upper()
            if cid and cid in key_to_idx:
                target_idx = key_to_idx[cid]
        if target_idx is None and method != "unmatched":
            tn = normalize_title(note.get("paper_title", ""))
            if tn and tn in title_to_idx:
                target_idx = title_to_idx[tn]

        if target_idx is not None:
            notes_by_idx[target_idx].append(note)
        else:
            unmatched.append(note)

    return notes_by_idx, unmatched


def build_review_bundle(
    manifest_items: list[dict[str, Any]],
    out_dir: Path,
    topic: str = "",
    notes_data: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Build evidence_matrix.csv, reading_cards/*.md, thematic_clusters.md, review_outline.md, references, and review_bundle.md."""
    out_dir.mkdir(parents=True, exist_ok=True)
    cards_dir = out_dir / "reading_cards"
    cards_dir.mkdir(parents=True, exist_ok=True)

    matrix_path = out_dir / "evidence_matrix.csv"
    gbt_path = out_dir / "references_gbt7714.txt"
    bib_path = out_dir / "references.bib"
    clusters_path = out_dir / "thematic_clusters.md"
    outline_path = out_dir / "review_outline.md"
    bundle_path = out_dir / "review_bundle.md"

    notes_by_idx, unmatched_notes = _build_note_index(manifest_items, notes_data)

    matrix_fields = [
        "cnki_id",
        "title",
        "authors",
        "journal",
        "date",
        "core_tier",
        "doi",
        "abstract",
        "keywords",
        "pdf_path",
        "page_count",
        "needs_ocr",
        "notes_count",
        "note_tags",
        "research_question",
        "methodology",
        "key_findings",
        "limitations",
        "evidence_quotes",
    ]

    with_notes_count = 0
    with_extracted_count = 0
    metadata_only: list[str] = []
    ocr_needed: list[str] = []
    gbt_lines: list[str] = []
    card_paths: list[str] = []
    year_counts: dict[str, int] = defaultdict(int)
    core_count = 0

    # Theme clusters: theme -> list of (ref_num, ref_id, title, note_or_summary)
    theme_entries: dict[str, list[dict[str, Any]]] = defaultdict(list)
    dim_buckets: dict[str, list[str]] = defaultdict(list)

    with matrix_path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=matrix_fields)
        writer.writeheader()

        for idx, item in enumerate(manifest_items, 1):
            p_notes = notes_by_idx.get(idx - 1, [])
            ref_id = _paper_ref_id(item, idx)
            title = clean_text(item.get("title") or "无题")
            safe_id = safe_filename_part(ref_id, max_len=80)
            pdf_path = clean_text(item.get("pdfPath") or item.get("pdf_path"))
            md_path = clean_text(item.get("extractedMdPath") or item.get("extracted_md_path"))
            needs_ocr = bool(item.get("needsOcr", item.get("needs_ocr", False)))
            page_count = item.get("pageCount", item.get("page_count", 0)) or 0
            year = extract_year(item.get("date", ""))
            year_counts[str(year) if year else "未知"] += 1
            if item.get("isCore") or clean_text(item.get("coreLabel")):
                core_count += 1

            has_notes = len(p_notes) > 0
            has_extracted = bool(md_path)
            if has_notes:
                with_notes_count += 1
            if (has_extracted or pdf_path) and not needs_ocr:
                with_extracted_count += 1
            if not has_notes and not has_extracted and not pdf_path:
                metadata_only.append(f"{ref_id} — {title}")
            if needs_ocr:
                ocr_needed.append(f"{ref_id} — {title}")

            # Classify notes into matrix columns
            rq_list: list[str] = []
            method_list: list[str] = []
            finding_list: list[str] = []
            limit_list: list[str] = []
            all_quotes: list[str] = []
            all_tags: list[str] = []

            for n in p_notes:
                formatted = format_note_citation(n, ref_id)
                all_quotes.append(formatted)
                for tg in n.get("tags") or []:
                    if tg and tg not in all_tags:
                        all_tags.append(tg)
                dims = classify_note_dimensions(n)
                if "research_question" in dims:
                    rq_list.append(formatted)
                    dim_buckets["research_question"].append(f"- **[{idx}]** {formatted}")
                if "methodology" in dims:
                    method_list.append(formatted)
                    dim_buckets["methodology"].append(f"- **[{idx}]** {formatted}")
                if "key_findings" in dims:
                    finding_list.append(formatted)
                    dim_buckets["key_findings"].append(f"- **[{idx}]** {formatted}")
                if "limitations" in dims:
                    limit_list.append(formatted)
                    dim_buckets["limitations"].append(f"- **[{idx}]** {formatted}")

                # Thematic clustering uses note tags first
                if n.get("tags"):
                    for tg in n["tags"]:
                        theme_entries[tg].append(
                            {
                                "ref_num": idx,
                                "ref_id": ref_id,
                                "title": title,
                                "text": formatted,
                                "from_note": True,
                            }
                        )

            # Fallback to paper keywords in thematic clustering if paper has no note tags
            if not all_tags:
                for kw in split_keywords(item.get("keywords"))[:4]:
                    summary = clean_text(item.get("abstract"))[:120] or title
                    theme_entries[kw].append(
                        {
                            "ref_num": idx,
                            "ref_id": ref_id,
                            "title": title,
                            "text": f"[{ref_id} | 摘要线索] {summary}",
                            "from_note": False,
                        }
                    )

            writer.writerow(
                {
                    "cnki_id": ref_id,
                    "title": title,
                    "authors": "; ".join(split_authors(item.get("authors") or item.get("author"))),
                    "journal": clean_text(item.get("journal")),
                    "date": clean_text(item.get("date")),
                    "core_tier": clean_text(item.get("coreLabel") or ("是" if item.get("isCore") else "")),
                    "doi": clean_text(item.get("doi")),
                    "abstract": clean_text(item.get("abstract")),
                    "keywords": "; ".join(split_keywords(item.get("keywords"))),
                    "pdf_path": pdf_path,
                    "page_count": page_count if page_count else "",
                    "needs_ocr": str(needs_ocr).lower(),
                    "notes_count": len(p_notes),
                    "note_tags": "; ".join(all_tags),
                    "research_question": "\n".join(rq_list),
                    "methodology": "\n".join(method_list),
                    "key_findings": "\n".join(finding_list),
                    "limitations": "\n".join(limit_list),
                    "evidence_quotes": "\n".join(all_quotes),
                }
            )

            gbt_lines.append(_gbt7714_line(idx, item))

            # Evidence source status badge
            source_parts: list[str] = []
            if has_notes:
                source_parts.append(f"研学笔记已入库（{len(p_notes)} 条）")
            if has_extracted:
                source_parts.append("本地 PDF 已提取")
            elif pdf_path:
                source_parts.append("本地 PDF 已归档（待提取）")
            source_status = " + ".join(source_parts) if source_parts else "仅元数据"

            card_file = cards_dir / f"{safe_id}.md"
            authors_str = "; ".join(split_authors(item.get("authors") or item.get("author"))) or "未知"
            kws_str = "; ".join(split_keywords(item.get("keywords"))) or "无"
            abstract_str = clean_text(item.get("abstract")) or "_（暂缺摘要，请从全文或研学补充）_"
            card_lines = [
                f"# {title}",
                "",
                f"- **文献编号**：`[{idx}]` | **文献 ID**：`{ref_id}`",
                f"- **证据状态**：{source_status}",
                f"- **作者**：{authors_str}",
                f"- **来源/期刊**：{clean_text(item.get('journal')) or '未知'}",
                f"- **发表时间**：{clean_text(item.get('date')) or '未知'}",
                f"- **类型**：{clean_text(item.get('type')) or '未知'}",
                f"- **核心级别**：{clean_text(item.get('coreLabel')) or '否'}",
                f"- **DOI**：{clean_text(item.get('doi')) or '无'}",
                f"- **关键词**：{kws_str}",
                f"- **研学标签**：{'; '.join(all_tags) or '无'}",
                f"- **全文 PDF**：{pdf_path or '未下载（如走知网研学精读可忽略）'}",
                f"- **页数**：{page_count if page_count else '未知'} | **需要 OCR**：{'是' if needs_ocr else '否'}",
                f"- **提取 Markdown**：{md_path or '无'}",
                "",
                "## 摘要",
                "",
                abstract_str,
                "",
            ]
            if p_notes:
                card_lines.append(f"## 知网研学精读笔记（共 {len(p_notes)} 条）")
                card_lines.append("")
                for n in p_notes:
                    dims = classify_note_dimensions(n)
                    dim_badge = f" · 维度：`{', '.join(dims)}`" if dims else ""
                    tag_badge = f" · 标签：`{', '.join(n.get('tags') or [])}`" if n.get("tags") else ""
                    page_badge = f" · `{n['page']}`" if n.get("page") else ""
                    card_lines.append(f"### `{n.get('note_id', 'note')}`{page_badge}{tag_badge}{dim_badge}")
                    if n.get("quote"):
                        card_lines.append(f"> {n['quote']}")
                    if n.get("comment"):
                        card_lines.append(f"- **批注**：{n['comment']}")
                    card_lines.append("")
            else:
                card_lines.extend(
                    [
                        "## 精读证据栏（待补充，每条须标注页码锚点如 `[p.3]`）",
                        "",
                        "- **研究问题 / 目标**：",
                        "- **研究方法 / 对象 / 样本**：",
                        "- **核心发现**：",
                        "- **研究局限与不足**：",
                        "- **关键原文摘录**：",
                        "",
                    ]
                )
            card_file.write_text("\n".join(card_lines), encoding="utf-8")
            card_paths.append(str(card_file))

    gbt_path.write_text("\n".join(gbt_lines) + ("\n" if gbt_lines else ""), encoding="utf-8")
    bib_path.write_text(render_bibtex(manifest_items), encoding="utf-8")

    # Thematic clusters sorted by distinct paper count desc
    sorted_themes = sorted(
        theme_entries.items(),
        key=lambda kv: (len({x["ref_id"] for x in kv[1]}), len(kv[1]), kv[0]),
        reverse=True,
    )
    cluster_lines = [
        f"# 主题聚类证据汇编{('：' + topic) if topic else ''}",
        "",
        "按知网研学笔记标签（无笔记标签时回退至文献关键词）自动归类，方便横向比较并直接起草综述分节。",
        "",
    ]
    if not sorted_themes:
        cluster_lines.append("> 暂无可用标签或关键词，请先导入含标签的研学笔记或题录。")
    else:
        for theme, hits in sorted_themes:
            distinct_refs = sorted({x["ref_num"] for x in hits})
            note_hits = sum(1 for x in hits if x["from_note"])
            cluster_lines.append(
                f"## {theme}（涉及 {len(distinct_refs)} 篇文献 · 研学笔记 {note_hits} 条）"
            )
            cluster_lines.append("")
            cluster_lines.append(f"- 关联文献编号：{', '.join(f'[{n}]' for n in distinct_refs)}")
            for h in hits:
                cluster_lines.append(f"- **[{h['ref_num']}] {h['title']}**：{h['text']}")
            cluster_lines.append("")
    clusters_path.write_text("\n".join(cluster_lines) + "\n", encoding="utf-8")

    # Review outline skeleton
    year_summary = "、".join(f"{y}年({c}篇)" for y, c in sorted(year_counts.items(), reverse=True)) or "暂无"
    outline_lines = [
        f"# 文献综述写作提纲{('：' + topic) if topic else ''}",
        "",
        "## 一、研究背景与检索筛选概况",
        f"- 纳入文献总数：**{len(manifest_items)}** 篇（其中核心期刊 **{core_count}** 篇）",
        f"- 年份分布：{year_summary}",
        f"- 证据来源：已关联研学精读笔记 **{with_notes_count}** 篇 / 已提取本地 PDF **{with_extracted_count}** 篇 / 仅元数据 **{len(metadata_only)}** 篇",
        "- 写作提示：简述检索词组合、筛选标准（期刊级别、年限）与纳排范围。",
        "",
        "## 二、研究现状与主题脉络（按主题聚类自动生成）",
        "",
    ]
    top_themes = sorted_themes[:8]
    if top_themes:
        for t_idx, (theme, hits) in enumerate(top_themes, 1):
            distinct_refs = sorted({x["ref_num"] for x in hits})
            outline_lines.append(f"### 2.{t_idx} {theme}（引用：{', '.join(f'[{n}]' for n in distinct_refs)}）")
            sample_notes = [h for h in hits if h["from_note"]][:3]
            if sample_notes:
                outline_lines.append("- 核心研学证据：")
                for sn in sample_notes:
                    outline_lines.append(f"  - {sn['text']}")
            else:
                outline_lines.append("- 线索提示：当前聚类主要来自文献摘要/关键词，建议补录研学摘录。")
            outline_lines.append("")
    else:
        outline_lines.append("- （待补充主题标签或关键词后重新运行 `review-prep`）")
        outline_lines.append("")

    outline_lines.extend(
        [
            "## 三、研究问题与方法演进对比",
            "### 3.1 主要研究问题",
            *(dim_buckets.get("research_question") or ["- （可为研学笔记打标签 `#研究问题` 自动汇总至此处）"]),
            "",
            "### 3.2 研究方法与样本特征",
            *(dim_buckets.get("methodology") or ["- （可为研学笔记打标签 `#方法` 自动汇总至此处）"]),
            "",
            "### 3.3 主要结论汇总",
            *(dim_buckets.get("key_findings") or ["- （可为研学笔记打标签 `#结论` 自动汇总至此处）"]),
            "",
            "## 四、现有研究局限与未来展望",
            *(dim_buckets.get("limitations") or ["- （可为研学笔记打标签 `#局限` 自动汇总至此处）"]),
            "",
            "## 五、参考文献（GB/T 7714-2015）",
            "",
            *gbt_lines,
            "",
        ]
    )
    outline_path.write_text("\n".join(outline_lines), encoding="utf-8")

    # Summary bundle guide
    bundle_lines = [
        f"# 综述制作准备包{('：' + topic) if topic else ''}",
        "",
        f"- 纳入元数据文献总数：**{len(manifest_items)}** 篇",
        f"- **有研学精读笔记**：**{with_notes_count}** 篇（共 {len(notes_data.get('notes', [])) if isinstance(notes_data, dict) else 0} 条笔记，未关联 {len(unmatched_notes)} 条）",
        f"- **有本地提取/有效 PDF**：**{with_extracted_count}** 篇",
        f"- **仅元数据（既无研学笔记也无本地全文）**：**{len(metadata_only)}** 篇",
        f"- 疑似扫描版 PDF（待 OCR）：**{len(ocr_needed)}** 篇",
        "",
        "## 产物清单",
        "",
        f"- 证据提取矩阵：`{matrix_path.name}`（已自动回填研学笔记维度与摘录）",
        f"- 逐篇精读卡片：`reading_cards/`（{len(card_paths)} 张，已内嵌研学笔记）",
        f"- 主题聚类证据：`{clusters_path.name}`",
        f"- 综述写作提纲：`{outline_path.name}`",
        f"- GB/T 7714 参考文献：`{gbt_path.name}`",
        f"- BibTeX 参考文献：`{bib_path.name}`",
        "",
        "## 引文溯源硬约束（写作规范）",
        "",
        "1. **禁止“看题名写综述”**：任何具体观点、数据、方法论描述必须能在研学摘录或已提取全文中找到依据。",
        "2. **强制溯源锚点**：核心论断后必须附带 `[<cnki_id> | note_XXXX | p.<页码>]` 或 `[<cnki_id> | p.<页码>]`。",
        "3. **区分证据等级**：`仅元数据` 文献只能做背景概述，不得臆测正文细节。",
        "",
    ]
    if unmatched_notes:
        bundle_lines.append("## 未关联研学笔记预警（请核对题名或补充 DOI 后重跑 `import-notes`）")
        bundle_lines.append("")
        for un in unmatched_notes[:30]:
            preview = clean_text(un.get("quote") or un.get("comment"))[:80]
            bundle_lines.append(f"- `{un.get('note_id', 'note')}` 题名：`{un.get('paper_title') or '缺失'}` — {preview}")
        bundle_lines.append("")
    if metadata_only:
        bundle_lines.append("## 仅元数据预警（尚未关联研学笔记或本地全文）")
        bundle_lines.append("")
        bundle_lines.extend(f"- {m}" for m in metadata_only)
        bundle_lines.append("")
    if ocr_needed:
        bundle_lines.append("## 待 OCR 预警")
        bundle_lines.append("")
        bundle_lines.extend(f"- {o}" for o in ocr_needed)
        bundle_lines.append("")

    bundle_lines.append("## 纳入文献与编号对照")
    bundle_lines.append("")
    for line in gbt_lines:
        bundle_lines.append(f"- {line}")
    bundle_path.write_text("\n".join(bundle_lines) + "\n", encoding="utf-8")

    return {
        "ok": True,
        "count": len(manifest_items),
        "withNotesCount": with_notes_count,
        "withExtractedCount": with_extracted_count,
        "metadataOnlyCount": len(metadata_only),
        "missingPdfCount": sum(1 for item in manifest_items if not clean_text(item.get("pdfPath") or item.get("pdf_path"))),
        "ocrNeededCount": len(ocr_needed),
        "unmatchedNotesCount": len(unmatched_notes),
        "evidenceMatrixPath": str(matrix_path),
        "readingCardsDir": str(cards_dir),
        "thematicClustersPath": str(clusters_path),
        "reviewOutlinePath": str(outline_path),
        "gbt7714Path": str(gbt_path),
        "bibtexPath": str(bib_path),
        "bundlePath": str(bundle_path),
    }


def load_manifest_items(manifest_path: Optional[Path], catalog_path: Optional[Path] = None) -> list[dict[str, Any]]:
    """Load items from project manifest.json, falling back to or enriching from catalog.json without duplicating entries."""
    items_map: dict[str, dict[str, Any]] = {}
    doi_index: dict[str, str] = {}
    title_index: dict[str, str] = {}
    order: list[str] = []

    def merge_into(target_key: str, incoming: dict[str, Any]) -> None:
        merged = dict(items_map[target_key])
        for k, v in incoming.items():
            if v not in (None, "", [], {}):
                merged[k] = v
        items_map[target_key] = merged
        doi = clean_text(merged.get("doi")).lower()
        tnorm = normalize_title(merged.get("title", ""))
        if doi:
            doi_index[doi] = target_key
        if tnorm:
            title_index[tnorm] = target_key

    def upsert(val: dict[str, Any]) -> None:
        ckey = canonical_key(val)
        doi = clean_text(val.get("doi")).lower()
        tnorm = normalize_title(val.get("title", ""))
        if ckey in items_map:
            merge_into(ckey, val)
            return
        if doi and doi in doi_index:
            merge_into(doi_index[doi], val)
            return
        if tnorm and tnorm in title_index:
            merge_into(title_index[tnorm], val)
            return
        items_map[ckey] = dict(val)
        order.append(ckey)
        if doi:
            doi_index[doi] = ckey
        if tnorm:
            title_index[tnorm] = ckey

    if catalog_path is not None and catalog_path.exists():
        cat = json.loads(catalog_path.read_text(encoding="utf-8"))
        entries = cat.get("entries", cat if isinstance(cat, list) else [])
        for e in entries:
            if isinstance(e, dict):
                upsert(e)

    if manifest_path is not None and manifest_path.is_file():
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
        raw_items = data.get("items", {})
        if isinstance(raw_items, dict):
            for val in raw_items.values():
                if isinstance(val, dict):
                    upsert(val)
        elif isinstance(raw_items, list):
            for val in raw_items:
                if isinstance(val, dict):
                    upsert(val)

    return [items_map[k] for k in order]
