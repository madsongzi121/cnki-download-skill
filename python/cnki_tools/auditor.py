"""Catalog coverage auditor with accurate keyword redundancy, zero-hit, and interrupted-run alerts."""

from __future__ import annotations

from collections import Counter
from typing import Any, Optional

from .ranker import lookup_core_label
from .schema import clean_text, extract_year


def audit_catalog(
    catalog: dict[str, Any],
    core_journals: dict[str, dict[str, Any]],
    topic_groups: Optional[list[list[str]]] = None,
) -> dict[str, Any]:
    """Compute coverage statistics and actionable warnings without failing on empty inputs."""
    entries: list[dict[str, Any]] = catalog.get("entries", []) if isinstance(catalog, dict) else []
    requested_keywords: list[str] = [clean_text(k) for k in catalog.get("requestedKeywords", []) if clean_text(k)]
    keyword_runs: list[dict[str, Any]] = [r for r in catalog.get("keywordRuns", []) if isinstance(r, dict)]
    total = len(entries)

    types: Counter[str] = Counter()
    years: Counter[str] = Counter()
    journals: Counter[str] = Counter()
    core_journal_counts: dict[str, dict[str, Any]] = {}

    kw_total_hits: Counter[str] = Counter()
    kw_exclusive_hits: Counter[str] = Counter()

    all_keywords: list[str] = []
    seen_kw: set[str] = set()
    for kw in requested_keywords:
        if kw not in seen_kw:
            seen_kw.add(kw)
            all_keywords.append(kw)
    for run in keyword_runs:
        rkw = clean_text(run.get("keyword"))
        if rkw and rkw not in seen_kw:
            seen_kw.add(rkw)
            all_keywords.append(rkw)

    for e in entries:
        dtype = clean_text(e.get("type") or e.get("dataType")) or "未知"
        types[dtype] += 1
        y = extract_year(e.get("date", ""))
        years[str(y) if y else "未知"] += 1
        journal = clean_text(e.get("journal") or e.get("source")) or "未知"
        journals[journal] += 1
        core_label = lookup_core_label(journal, core_journals)
        if core_label:
            if journal not in core_journal_counts:
                core_journal_counts[journal] = {"count": 0, "label": core_label}
            core_journal_counts[journal]["count"] += 1

        matched_kws = [clean_text(k) for k in e.get("matchedByKeywords", []) if clean_text(k)]
        # Deduplicate per paper
        uniq_kws = list(dict.fromkeys(matched_kws))
        for kw in uniq_kws:
            if kw not in seen_kw:
                seen_kw.add(kw)
                all_keywords.append(kw)
            kw_total_hits[kw] += 1
        if len(uniq_kws) == 1:
            kw_exclusive_hits[uniq_kws[0]] += 1

    raw_hits_by_kw: dict[str, int] = {}
    interrupted_keywords: list[dict[str, Any]] = []
    for run in keyword_runs:
        rkw = clean_text(run.get("keyword"))
        if not rkw:
            continue
        raw_hits = int(run.get("rawHits", run.get("collected", 0)) or 0)
        raw_hits_by_kw[rkw] = raw_hits_by_kw.get(rkw, 0) + raw_hits
        status = clean_text(run.get("status"))
        if status and status not in ("ok", "completed", "no_data"):
            interrupted_keywords.append(
                {
                    "keyword": rkw,
                    "status": status,
                    "pagesCompleted": int(run.get("pagesCompleted", 0) or 0),
                    "reason": clean_text(run.get("reason") or ""),
                }
            )

    keyword_stats: list[dict[str, Any]] = []
    zero_hit_keywords: list[str] = []
    redundant_keywords: list[str] = []
    for kw in all_keywords:
        total_matched = kw_total_hits.get(kw, 0)
        exclusive = kw_exclusive_hits.get(kw, 0)
        raw_hits = raw_hits_by_kw.get(kw, total_matched)
        keyword_stats.append(
            {
                "keyword": kw,
                "rawHits": raw_hits,
                "matchedEntries": total_matched,
                "exclusiveEntries": exclusive,
            }
        )
        if total_matched == 0 and raw_hits == 0:
            zero_hit_keywords.append(kw)
        elif exclusive == 0 and total_matched > 0:
            redundant_keywords.append(kw)

    core_papers = sum(v["count"] for v in core_journal_counts.values())
    thesis_count = types.get("硕士", 0) + types.get("博士", 0) + types.get("学位论文", 0)
    thesis_ratio = (thesis_count / total) if total > 0 else 0.0

    # Topic group coverage (configured by user project, never hardcoded to one discipline)
    group_coverage: list[dict[str, Any]] = []
    if topic_groups:
        for idx, group in enumerate(topic_groups, 1):
            hits = 0
            for e in entries:
                blob = f"{clean_text(e.get('title'))} {' '.join(e.get('keywords') or [])} {clean_text(e.get('abstract'))}".lower()
                if any(clean_text(term).lower() in blob for term in group if clean_text(term)):
                    hits += 1
            group_coverage.append({"groupIndex": idx, "terms": group, "matchedEntries": hits})

    warnings: list[str] = []
    if total == 0:
        warnings.append("清单为空（0 篇）。请检查检索词、网络连通性或是否因验证/登录中断。")
    else:
        if core_papers == 0:
            warnings.append("未命中已知核心期刊表中的任何期刊；可补充目标学科核心期刊名检索，或用 --journals-file 导入本学科核心目录。")
        if thesis_ratio > 0.5:
            warnings.append(f"学位论文占比偏高（{thesis_count}/{total} = {thesis_ratio*100:.0f}%），建议补充核心期刊限定词或期刊来源检索。")
    if zero_hit_keywords:
        warnings.append(f"以下关键词命中 0 篇：{', '.join(zero_hit_keywords)}")
    if redundant_keywords:
        warnings.append(f"以下关键词去重后独占新增 0 篇（与其他词完全重叠）：{', '.join(redundant_keywords)}")
    if interrupted_keywords:
        desc = ", ".join(f"{it['keyword']}({it['status']})" for it in interrupted_keywords)
        warnings.append(f"以下关键词采集未正常完成（可能存在漏检，请处理后 --resume）：{desc}")
    for gc in group_coverage:
        if total > 0 and gc["matchedEntries"] == 0:
            warnings.append(f"主题词组 {gc['groupIndex']}（{'/'.join(gc['terms'])}）覆盖为 0 篇。")

    return {
        "total": total,
        "corePaperCount": core_papers,
        "coreJournals": core_journal_counts,
        "thesisCount": thesis_count,
        "thesisRatio": round(thesis_ratio, 4),
        "typeDistribution": dict(types.most_common()),
        "yearDistribution": dict(sorted(years.items(), key=lambda kv: (kv[0] != "未知", kv[0]), reverse=True)),
        "topJournals": [{"journal": j, "count": c, "coreLabel": lookup_core_label(j, core_journals)} for j, c in journals.most_common(20)],
        "keywordStats": keyword_stats,
        "zeroHitKeywords": zero_hit_keywords,
        "redundantKeywords": redundant_keywords,
        "interruptedKeywords": interrupted_keywords,
        "topicGroupCoverage": group_coverage,
        "warnings": warnings,
    }


def render_audit_markdown(report: dict[str, Any]) -> str:
    total = report["total"]
    lines = [
        f"# 全面性审核报告（共 {total} 篇）",
        "",
        f"- 核心期刊论文：{report['corePaperCount']} 篇",
        f"- 学位论文占比：{report['thesisCount']}/{total} = {report['thesisRatio']*100:.0f}%",
        "",
        "## 类型分布",
    ]
    if report["typeDistribution"]:
        lines.extend(f"- {k}: {v}" for k, v in report["typeDistribution"].items())
    else:
        lines.append("- 无")

    lines.append("\n## 年份分布")
    if report["yearDistribution"]:
        lines.extend(f"- {k}: {v}" for k, v in report["yearDistribution"].items())
    else:
        lines.append("- 无")

    lines.append("\n## 期刊分布（前 20）")
    if report["topJournals"]:
        for item in report["topJournals"]:
            tag = f"（{item['coreLabel']}）" if item["coreLabel"] else ""
            lines.append(f"- {item['journal']}: {item['count']}{tag}")
    else:
        lines.append("- 无")

    lines.append("\n## 关键词贡献")
    if report["keywordStats"]:
        lines.append("| 关键词 | 原始命中 | 覆盖条目 | 独占新增 |")
        lines.append("|---|---|---|---|")
        for ks in report["keywordStats"]:
            lines.append(f"| {ks['keyword']} | {ks['rawHits']} | {ks['matchedEntries']} | {ks['exclusiveEntries']} |")
    else:
        lines.append("- 无关键词记录（可能为题录文件导入）")

    if report["topicGroupCoverage"]:
        lines.append("\n## 主题词组覆盖")
        for gc in report["topicGroupCoverage"]:
            lines.append(f"- 组 {gc['groupIndex']}（{' / '.join(gc['terms'])}）: {gc['matchedEntries']} 篇")

    lines.append("\n## 自动告警")
    if report["warnings"]:
        lines.extend(f"- {w}" for w in report["warnings"])
    else:
        lines.append("- 无明显告警。")
    return "\n".join(lines) + "\n"
