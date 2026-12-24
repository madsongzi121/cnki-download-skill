"""Unified CLI entrypoint for python -m cnki_tools."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Optional

from .auditor import audit_catalog, render_audit_markdown
from .citations import import_citation_file
from .estudy_notes import merge_and_save_notes, parse_notes_file
from .pdf_tools import extract_pdf_text, verify_pdf
from .ranker import (
    build_download_queue,
    load_core_journals,
    rank_entries,
    render_bibtex,
    render_markdown,
    render_refworks,
    render_ris,
    write_csv,
)
from .review_prep import build_review_bundle, load_manifest_items
from .schema import load_catalog, merge_catalogs, write_json_atomic


def _parse_topic_groups(raw_groups: Optional[list[str]], topic_file: Optional[Path]) -> list[list[str]]:
    groups: list[list[str]] = []
    if topic_file is not None and topic_file.exists():
        data = json.loads(topic_file.read_text(encoding="utf-8"))
        tg = data.get("topicGroups", []) if isinstance(data, dict) else []
        if isinstance(tg, list):
            for g in tg:
                if isinstance(g, list):
                    cleaned = [str(x).strip() for x in g if str(x).strip()]
                    if cleaned:
                        groups.append(cleaned)
    for rg in raw_groups or []:
        cleaned = [x.strip() for x in rg.replace("；", ",").replace(";", ",").split(",") if x.strip()]
        if cleaned:
            groups.append(cleaned)
    return groups


def _print_json(data: Any) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2))


def cmd_merge(args: argparse.Namespace) -> int:
    catalogs = [load_catalog(Path(p)) for p in args.inputs]
    merged = merge_catalogs(catalogs)
    out = Path(args.output)
    write_json_atomic(out, merged)
    _print_json({"ok": True, "output": str(out), "count": len(merged["entries"])})
    return 0


def cmd_import_citations(args: argparse.Namespace) -> int:
    imported = import_citation_file(Path(args.file), fmt=args.format)
    catalogs = []
    if args.existing:
        ep = Path(args.existing)
        if ep.exists():
            catalogs.append(load_catalog(ep))
    catalogs.append(imported)
    merged = merge_catalogs(catalogs)
    out = Path(args.output)
    write_json_atomic(out, merged)
    _print_json(
        {
            "ok": True,
            "output": str(out),
            "importedCount": len(imported["entries"]),
            "totalCount": len(merged["entries"]),
            "format": imported.get("importInfo", {}).get("format", args.format),
        }
    )
    return 0


def cmd_rank(args: argparse.Namespace) -> int:
    catalog = load_catalog(Path(args.catalog))
    default_j = Path(args.default_journals) if args.default_journals else None
    extra_j = Path(args.journals_file) if args.journals_file else None
    core_journals = load_core_journals(default_path=default_j, extra_path=extra_j)
    topic_file = Path(args.topic_file) if args.topic_file else None
    topic_groups = _parse_topic_groups(args.group, topic_file)

    ranked = rank_entries(
        catalog["entries"],
        core_journals=core_journals,
        topic_groups=topic_groups,
        core_only=args.core_only,
        min_year=args.min_year,
        limit=args.limit,
    )

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    md_path = out_dir / "ranked_catalog.md"
    csv_path = out_dir / "ranked_catalog.csv"
    json_path = out_dir / "ranked_catalog.json"
    bib_path = out_dir / "references.bib"
    ris_path = out_dir / "references.ris"
    estudy_ris_path = out_dir / "estudy_import.ris"
    estudy_rw_path = out_dir / "estudy_import_refworks.txt"
    queue_path = Path(args.queue_out) if args.queue_out else (out_dir / "download_queue.json")

    md_path.write_text(render_markdown(ranked, title=args.title), encoding="utf-8")
    write_csv(ranked, csv_path)
    write_json_atomic(json_path, {"schemaVersion": "1.0", "count": len(ranked), "entries": ranked})
    bib_path.write_text(render_bibtex(ranked), encoding="utf-8")
    ris_content = render_ris(ranked)
    ris_path.write_text(ris_content, encoding="utf-8")
    estudy_ris_path.write_text(ris_content, encoding="utf-8")
    estudy_rw_path.write_text(render_refworks(ranked), encoding="utf-8")
    queue = build_download_queue(ranked)
    write_json_atomic(queue_path, queue)

    summary = {
        "ok": True,
        "count": len(ranked),
        "coreCount": sum(1 for e in ranked if e.get("isCore")),
        "markdownPath": str(md_path),
        "csvPath": str(csv_path),
        "jsonPath": str(json_path),
        "bibPath": str(bib_path),
        "risPath": str(ris_path),
        "estudyRisPath": str(estudy_ris_path),
        "estudyRefworksPath": str(estudy_rw_path),
        "queuePath": str(queue_path),
    }
    _print_json(summary)
    return 0


def cmd_audit(args: argparse.Namespace) -> int:
    catalog = load_catalog(Path(args.catalog))
    default_j = Path(args.default_journals) if args.default_journals else None
    extra_j = Path(args.journals_file) if args.journals_file else None
    core_journals = load_core_journals(default_path=default_j, extra_path=extra_j)
    topic_file = Path(args.topic_file) if args.topic_file else None
    topic_groups = _parse_topic_groups(args.group, topic_file)

    report = audit_catalog(catalog, core_journals=core_journals, topic_groups=topic_groups)
    md = render_audit_markdown(report)
    if args.out_md:
        p = Path(args.out_md)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(md, encoding="utf-8")
    if args.out_json:
        write_json_atomic(Path(args.out_json), report)
    if args.json:
        _print_json(report)
    else:
        print(md)
    return 0


def cmd_verify_pdf(args: argparse.Namespace) -> int:
    res = verify_pdf(Path(args.pdf))
    _print_json(res)
    return 0 if res["valid"] else 1


def cmd_extract(args: argparse.Namespace) -> int:
    meta = json.loads(args.meta_json) if args.meta_json else {}
    res = extract_pdf_text(
        pdf_path=Path(args.pdf),
        out_dir=Path(args.out_dir),
        paper_meta=meta,
        min_avg_chars_per_page=args.min_avg_chars,
        force=args.force,
    )
    _print_json(res)
    return 0 if res["ok"] else 1


def cmd_import_notes(args: argparse.Namespace) -> int:
    manifest_path = Path(args.manifest) if args.manifest else None
    catalog_path = Path(args.catalog) if args.catalog else None
    papers = load_manifest_items(manifest_path, catalog_path=catalog_path)

    existing_notes: list[dict[str, Any]] = []
    if args.existing:
        ep = Path(args.existing)
        if ep.exists():
            data = json.loads(ep.read_text(encoding="utf-8"))
            existing_notes = data.get("notes", []) if isinstance(data, dict) else (data if isinstance(data, list) else [])

    incoming: list[dict[str, Any]] = []
    for fpath in args.files:
        incoming.extend(parse_notes_file(Path(fpath)))

    merged = merge_and_save_notes(existing_notes, incoming, papers)
    out = Path(args.output)
    write_json_atomic(out, merged)
    _print_json({"ok": True, "output": str(out), "parsedCount": len(incoming), **merged["stats"]})
    return 0


def cmd_review_prep(args: argparse.Namespace) -> int:
    manifest_path = Path(args.manifest)
    catalog_path = Path(args.catalog) if args.catalog else None
    items = load_manifest_items(manifest_path, catalog_path=catalog_path)
    notes_data: Optional[dict[str, Any]] = None
    if args.notes:
        np = Path(args.notes)
        if np.exists():
            notes_data = json.loads(np.read_text(encoding="utf-8"))
    res = build_review_bundle(items, Path(args.out_dir), topic=args.topic, notes_data=notes_data)
    _print_json(res)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="cnki_tools", description="CNKI Research Suite Python tools")
    sub = parser.add_subparsers(dest="command", required=True)

    p_merge = sub.add_parser("merge", help="Merge and deduplicate catalog JSON files")
    p_merge.add_argument("--inputs", nargs="+", required=True)
    p_merge.add_argument("--output", required=True)
    p_merge.set_defaults(func=cmd_merge)

    p_imp = sub.add_parser("import-citations", help="Import RefWorks/RIS/NoteExpress/EndNote/CSV/XLSX/JSON citations")
    p_imp.add_argument("--file", required=True)
    p_imp.add_argument("--format", default="auto", choices=["auto", "refworks", "ris", "noteexpress", "endnote", "csv", "xlsx", "json"])
    p_imp.add_argument("--existing")
    p_imp.add_argument("--output", required=True)
    p_imp.set_defaults(func=cmd_import_citations)

    p_notes = sub.add_parser("import-notes", help="Import CNKI E-Study reading notes and match to project papers")
    p_notes.add_argument("--files", nargs="+", required=True)
    p_notes.add_argument("--catalog")
    p_notes.add_argument("--manifest")
    p_notes.add_argument("--existing")
    p_notes.add_argument("--output", required=True)
    p_notes.set_defaults(func=cmd_import_notes)

    p_rank = sub.add_parser("rank", help="Rank catalog and export Markdown/CSV/JSON/BibTeX/RIS/queue")
    p_rank.add_argument("--catalog", required=True)
    p_rank.add_argument("--out-dir", required=True)
    p_rank.add_argument("--queue-out")
    p_rank.add_argument("--default-journals")
    p_rank.add_argument("--journals-file")
    p_rank.add_argument("--topic-file")
    p_rank.add_argument("--group", action="append", default=[])
    p_rank.add_argument("--core-only", action="store_true")
    p_rank.add_argument("--min-year", type=int)
    p_rank.add_argument("--limit", type=int)
    p_rank.add_argument("--title", default="论文清单")
    p_rank.set_defaults(func=cmd_rank)

    p_audit = sub.add_parser("audit", help="Audit catalog coverage and keyword redundancy")
    p_audit.add_argument("--catalog", required=True)
    p_audit.add_argument("--default-journals")
    p_audit.add_argument("--journals-file")
    p_audit.add_argument("--topic-file")
    p_audit.add_argument("--group", action="append", default=[])
    p_audit.add_argument("--out-md")
    p_audit.add_argument("--out-json")
    p_audit.add_argument("--json", action="store_true")
    p_audit.set_defaults(func=cmd_audit)

    p_verify = sub.add_parser("verify-pdf", help="Strictly verify a standard PDF")
    p_verify.add_argument("--pdf", required=True)
    p_verify.set_defaults(func=cmd_verify_pdf)

    p_ext = sub.add_parser("extract", help="Extract page-indexed text from a standard PDF")
    p_ext.add_argument("--pdf", required=True)
    p_ext.add_argument("--out-dir", required=True)
    p_ext.add_argument("--meta-json")
    p_ext.add_argument("--min-avg-chars", type=int, default=40)
    p_ext.add_argument("--force", action="store_true")
    p_ext.set_defaults(func=cmd_extract)

    p_rev = sub.add_parser("review-prep", help="Build review preparation bundle")
    p_rev.add_argument("--manifest", required=True)
    p_rev.add_argument("--catalog")
    p_rev.add_argument("--notes")
    p_rev.add_argument("--out-dir", required=True)
    p_rev.add_argument("--topic", default="")
    p_rev.set_defaults(func=cmd_review_prep)

    return parser


def main(argv: Optional[list[str]] = None) -> int:
    parser = build_parser()
    try:
        args = parser.parse_args(argv)
        return int(args.func(args))
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
