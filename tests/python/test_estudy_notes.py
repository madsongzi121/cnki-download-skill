from __future__ import annotations

import csv
import json
import tempfile
import unittest
from pathlib import Path

from docx import Document
import openpyxl

from cnki_tools.estudy_notes import (
    classify_note_dimensions,
    match_notes_to_catalog,
    merge_and_save_notes,
    parse_notes_file,
)
from cnki_tools.review_prep import build_review_bundle


class TestEstudyNotes(unittest.TestCase):
    def setUp(self) -> None:
        self.papers = [
            {
                "cnki_id": "CJFD:PAIN01",
                "title": "三叉神经痛患者护理服务设计研究",
                "authors": ["张三", "李四"],
                "journal": "中国疼痛医学杂志",
                "date": "2025-02-15",
                "type": "期刊",
                "coreLabel": "北大核心/CSCD",
                "doi": "10.1234/pain.2025.01",
                "abstract": "探讨全流程护理服务设计。",
                "keywords": ["三叉神经痛", "服务设计"],
            },
            {
                "cnki_id": "CJFD:DIGI02",
                "title": "智慧医疗交互体验综述研究",
                "authors": ["王五"],
                "journal": "装饰",
                "date": "2024-06-10",
                "type": "期刊",
                "coreLabel": "北大核心/CSSCI",
                "doi": "10.5678/zh.2024.02",
                "abstract": "智慧医疗交互趋势。",
                "keywords": ["智慧医疗", "交互设计"],
            },
        ]

    def test_parse_docx_table_and_paragraph_layouts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # Table layout
            t_path = Path(tmp) / "notes_table.docx"
            doc = Document()
            table = doc.add_table(rows=2, cols=5)
            headers = ["题名", "摘录", "笔记", "标签", "页码"]
            for i, h in enumerate(headers):
                table.rows[0].cells[i].text = h
            row_vals = [
                "三叉神经痛患者护理服务设计研究",
                "服务蓝图能够显著缩短患者候诊时间。",
                "研究结论：降低焦虑并提高依从性 #结论 #服务蓝图",
                "服务蓝图; 结论",
                "第4页",
            ]
            for i, v in enumerate(row_vals):
                table.rows[1].cells[i].text = v
            doc.save(str(t_path))
            parsed_t = parse_notes_file(t_path)
            self.assertEqual(len(parsed_t), 1)
            self.assertEqual(parsed_t[0]["page"], "p.4")
            self.assertIn("服务蓝图", parsed_t[0]["tags"])
            self.assertIn("key_findings", classify_note_dimensions(parsed_t[0]))

            # Paragraph layout
            p_path = Path(tmp) / "notes_para.docx"
            doc2 = Document()
            doc2.add_heading("1. 智慧医疗交互体验综述研究", level=2)
            doc2.add_paragraph("摘录：采用系统综述筛选 42 篇核心期刊。")
            doc2.add_paragraph("笔记：方法论偏重定性评估，定量实验不足。")
            doc2.add_paragraph("标签：方法; 局限")
            doc2.add_paragraph("页码：7")
            doc2.save(str(p_path))
            parsed_p = parse_notes_file(p_path)
            self.assertEqual(len(parsed_p), 1)
            self.assertEqual(parsed_p[0]["paper_title"], "智慧医疗交互体验综述研究")
            self.assertEqual(parsed_p[0]["page"], "p.7")
            dims = classify_note_dimensions(parsed_p[0])
            self.assertIn("methodology", dims)
            self.assertIn("limitations", dims)

    def test_parse_xlsx_md_txt_html_json(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # XLSX
            xp = Path(tmp) / "notes.xlsx"
            wb = openpyxl.Workbook()
            ws = wb.active
            ws.append(["文献题名", "原文摘录", "批注", "标签", "页码"])
            ws.append(["三叉神经痛患者护理服务设计研究", "纳入样本 N=120", "研究方法采用混合研究", "方法; 疼痛管理", "3"])
            wb.save(str(xp))
            self.assertEqual(len(parse_notes_file(xp)), 1)

            # Markdown
            mp = Path(tmp) / "notes.md"
            mp.write_text(
                "## 三叉神经痛患者护理服务设计研究\n> 如何重构疼痛门诊旅程？ [p.2]\n- 核心研究问题清晰 #研究问题 #疼痛管理\n",
                encoding="utf-8",
            )
            m_notes = parse_notes_file(mp)
            self.assertEqual(len(m_notes), 1)
            self.assertEqual(m_notes[0]["page"], "p.2")
            self.assertIn("research_question", classify_note_dimensions(m_notes[0]))

            # Structured TXT
            tp = Path(tmp) / "notes.txt"
            tp.write_text(
                "【题名】智慧医疗交互体验综述研究\n【摘录】现有样本局限于三甲医院。\n【批注】局限性明显\n【标签】局限\n【页码】p.9\n",
                encoding="utf-8",
            )
            t_notes = parse_notes_file(tp)
            self.assertEqual(len(t_notes), 1)
            self.assertEqual(t_notes[0]["page"], "p.9")

            # HTML table
            hp = Path(tmp) / "notes.html"
            hp.write_text(
                "<html><body><table><tr><th>题名</th><th>摘录</th><th>笔记</th><th>标签</th></tr>"
                "<tr><td>智慧医疗交互体验综述研究</td><td>交互反馈延迟</td><td>需优化</td><td>交互体验</td></tr></table></body></html>",
                encoding="utf-8",
            )
            self.assertEqual(len(parse_notes_file(hp)), 1)

            # JSON
            jp = Path(tmp) / "notes.json"
            jp.write_text(
                json.dumps({"notes": [{"doi": "10.1234/pain.2025.01", "quote": "DOI 关联摘录", "tags": ["疼痛管理"]}]}, ensure_ascii=False),
                encoding="utf-8",
            )
            self.assertEqual(len(parse_notes_file(jp)), 1)

    def test_strict_matching_dedup_and_review_bundle_integration(self) -> None:
        raw_notes = [
            {
                "paper_title": "三叉神经痛患者护理服务设计研究",
                "quote": "样本量 N=120",
                "comment": "方法清晰",
                "tags": ["方法", "疼痛管理"],
                "page": "p.3",
            },
            # Duplicate of first note
            {
                "paper_title": "三叉神经痛患者护理服务设计研究",
                "quote": "样本量 N=120",
                "comment": "方法清晰",
                "tags": ["方法", "疼痛管理"],
                "page": "p.3",
            },
            # Unrelated paper -> MUST remain unmatched
            {
                "paper_title": "完全无关的量子力学论文",
                "quote": "波函数坍缩",
                "comment": "不应误绑",
                "tags": ["物理"],
                "page": "p.1",
            },
        ]
        matched, unmatched = match_notes_to_catalog(raw_notes, self.papers)
        self.assertEqual(len(matched), 2)
        self.assertEqual(len(unmatched), 1)
        self.assertEqual(unmatched[0]["match_method"], "unmatched")

        merged = merge_and_save_notes([], raw_notes, self.papers)
        self.assertEqual(merged["stats"]["total"], 2)
        self.assertEqual(merged["stats"]["matched"], 1)
        self.assertEqual(merged["stats"]["unmatched"], 1)
        self.assertEqual(merged["stats"]["papersWithNotes"], 1)

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "review"
            res = build_review_bundle(self.papers, out_dir, topic="疼痛服务设计", notes_data=merged)
            self.assertEqual(res["withNotesCount"], 1)
            self.assertEqual(res["metadataOnlyCount"], 1)
            self.assertEqual(res["unmatchedNotesCount"], 1)
            self.assertTrue(Path(res["thematicClustersPath"]).exists())
            self.assertTrue(Path(res["reviewOutlinePath"]).exists())

            with Path(res["evidenceMatrixPath"]).open("r", encoding="utf-8-sig") as f:
                rows = list(csv.DictReader(f))
            pain_row = [r for r in rows if r["cnki_id"] == "CJFD:PAIN01"][0]
            self.assertEqual(pain_row["notes_count"], "1")
            self.assertIn("样本量 N=120", pain_row["methodology"])
            self.assertIn("CJFD:PAIN01 | note_0001 | p.3", pain_row["evidence_quotes"])

            card_md = (Path(res["readingCardsDir"]) / "CJFD_PAIN01.md").read_text(encoding="utf-8")
            self.assertIn("研学笔记已入库（1 条）", card_md)
            self.assertIn("样本量 N=120", card_md)

            clusters_md = Path(res["thematicClustersPath"]).read_text(encoding="utf-8")
            self.assertIn("## 疼痛管理", clusters_md)
            outline_md = Path(res["reviewOutlinePath"]).read_text(encoding="utf-8")
            self.assertIn("### 3.2 研究方法与样本特征", outline_md)
            self.assertIn("样本量 N=120", outline_md)
            bundle_md = Path(res["bundlePath"]).read_text(encoding="utf-8")
            self.assertIn("未关联研学笔记预警", bundle_md)
            self.assertIn("量子力学", bundle_md)


if __name__ == "__main__":
    unittest.main()
