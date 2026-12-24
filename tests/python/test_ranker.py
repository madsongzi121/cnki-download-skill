from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from cnki_tools.ranker import build_download_queue, load_core_journals, rank_entries, render_markdown, render_refworks
from cnki_tools.schema import load_catalog


class TestRanker(unittest.TestCase):
    def setUp(self) -> None:
        self.journals = load_core_journals(
            default_path=Path(__file__).resolve().parents[2] / "config" / "journals" / "core_journals.json"
        )

    def test_date_descending_newest_first(self) -> None:
        entries = [
            {"cnki_id": "CJFD:A", "title": "旧论文", "journal": "装饰", "date": "2023-05-01", "type": "期刊"},
            {"cnki_id": "CJFD:B", "title": "新论文", "journal": "装饰", "date": "2025-02-10", "type": "期刊"},
            {"cnki_id": "CJFD:C", "title": "中论文", "journal": "装饰", "date": "2024年08月", "type": "期刊"},
        ]
        ranked = rank_entries(entries, self.journals)
        self.assertEqual([e["cnki_id"] for e in ranked], ["CJFD:B", "CJFD:C", "CJFD:A"])

    def test_markdown_escapes_pipes_and_no_duplicate_tier_numbers(self) -> None:
        entries = [
            {"cnki_id": "CJFD:1", "title": "核心|带竖线", "journal": "中国疼痛医学杂志", "date": "2025-01", "type": "期刊"},
            {"cnki_id": "CJFD:2", "title": "普通期刊", "journal": "某普通刊", "date": "2024-01", "type": "期刊"},
            {"cnki_id": "CDMD:3", "title": "硕士论文", "journal": "某大学", "date": "2023-06", "type": "硕士"},
            {"cnki_id": "BOOK:4", "title": "章节文献", "journal": "某出版社", "date": "2022-01", "type": "图书章节"},
        ]
        ranked = rank_entries(entries, self.journals)
        md = render_markdown(ranked)
        self.assertIn("核心\\|带竖线", md)
        self.assertIn("## 一、核心期刊", md)
        self.assertIn("## 二、非核心期刊", md)
        self.assertIn("## 三、硕博论文与会议", md)
        self.assertIn("## 四、其他", md)
        self.assertEqual(md.count("## 三、"), 1)

    def test_custom_journals_and_topic_groups(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            extra_csv = Path(tmp) / "custom.csv"
            extra_csv.write_text("journal,tiers,disciplines\n自定义核心刊,T1/自建,交叉\n", encoding="utf-8")
            merged = load_core_journals(extra_path=extra_csv)
            entries = [
                {"cnki_id": "CJFD:10", "title": "普通论文", "journal": "自定义核心刊", "date": "2024-01", "type": "期刊"},
                {
                    "cnki_id": "CJFD:11",
                    "title": "疼痛管理中的服务设计",
                    "journal": "自定义核心刊",
                    "date": "2023-01",
                    "type": "期刊",
                },
            ]
            ranked = rank_entries(entries, merged, topic_groups=[["服务设计"], ["疼痛"]])
            self.assertEqual(ranked[0]["cnki_id"], "CJFD:11")
            self.assertEqual(ranked[0]["coreLabel"], "T1/自建")
            queue = build_download_queue(ranked)
            self.assertEqual(queue["items"][0]["cnki_id"], "CJFD:11")

    def test_handles_top_level_array_catalog_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "arr.json"
            p.write_text(json.dumps([{"title": "数组条目", "journal": "装饰", "date": "2024"}], ensure_ascii=False), encoding="utf-8")
            cat = load_catalog(p)
            self.assertEqual(len(cat["entries"]), 1)
            self.assertEqual(cat["entries"][0]["title"], "数组条目")

    def test_render_refworks_roundtrip_for_estudy_import(self) -> None:
        entries = [
            {
                "cnki_id": "CJFD:RW1",
                "title": "研学回导示例",
                "authors": ["张三", "李四"],
                "journal": "中国疼痛医学杂志",
                "date": "2025-02-01",
                "type": "期刊",
                "volume": "31",
                "issue": "2",
                "pages": "10-18",
                "abstract": "回导摘要",
                "keywords": ["疼痛管理", "护理"],
                "doi": "10.1234/rw.1",
            }
        ]
        rw = render_refworks(entries)
        self.assertIn("RT Journal Article", rw)
        self.assertIn("T1 研学回导示例", rw)
        self.assertIn("SP 10", rw)
        self.assertIn("OP 18", rw)
        self.assertIn("DO 10.1234/rw.1", rw)

    def test_bilingual_journal_and_conference_types(self) -> None:
        entries = [
            {"cnki_id": "CJFQ:BZ1", "title": "双语版核心刊", "journal": "包装工程(中英文)", "date": "2026-12-10", "type": "期刊"},
            {"cnki_id": "CPFD:CF1", "title": "中国会议论文", "journal": "某学术年会论文集", "date": "2026-11-01", "type": "中国会议"},
        ]
        ranked = rank_entries(entries, self.journals)
        self.assertEqual(ranked[0]["tier"], 0)
        self.assertEqual(ranked[0]["coreLabel"], "北大核心")
        self.assertEqual(ranked[1]["tier"], 2)


if __name__ == "__main__":
    unittest.main()
