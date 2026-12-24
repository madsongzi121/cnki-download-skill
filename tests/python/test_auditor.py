from __future__ import annotations

import unittest

from cnki_tools.auditor import audit_catalog, render_audit_markdown


class TestAuditor(unittest.TestCase):
    def test_empty_catalog_no_zero_division(self) -> None:
        cat = {"entries": [], "requestedKeywords": ["空词"], "keywordRuns": [{"keyword": "空词", "status": "no_data", "rawHits": 0}]}
        report = audit_catalog(cat, core_journals={})
        self.assertEqual(report["total"], 0)
        self.assertEqual(report["thesisRatio"], 0.0)
        self.assertIn("空词", report["zeroHitKeywords"])
        md = render_audit_markdown(report)
        self.assertIn("0 篇", md)

    def test_detects_zero_hit_redundant_and_interrupted_keywords(self) -> None:
        cat = {
            "requestedKeywords": ["词A", "词B", "零命中词", "中断词"],
            "keywordRuns": [
                {"keyword": "词A", "status": "completed", "rawHits": 2},
                {"keyword": "词B", "status": "completed", "rawHits": 1},
                {"keyword": "零命中词", "status": "no_data", "rawHits": 0},
                {"keyword": "中断词", "status": "captcha_required", "rawHits": 0, "pagesCompleted": 0},
            ],
            "entries": [
                {"title": "P1", "journal": "装饰", "date": "2025-01", "type": "期刊", "matchedByKeywords": ["词A", "词B"]},
                {"title": "P2", "journal": "普通刊", "date": "2024-01", "type": "期刊", "matchedByKeywords": ["词A"]},
            ],
        }
        core = {"装饰": {"name": "装饰", "tiers": ["北大核心", "CSSCI"], "disciplines": ["设计学"]}}
        report = audit_catalog(cat, core_journals=core)
        self.assertEqual(report["corePaperCount"], 1)
        self.assertEqual(report["zeroHitKeywords"], ["零命中词", "中断词"])
        self.assertEqual(report["redundantKeywords"], ["词B"])
        self.assertEqual(len(report["interruptedKeywords"]), 1)
        self.assertEqual(report["interruptedKeywords"][0]["keyword"], "中断词")
        self.assertTrue(any("未正常完成" in w for w in report["warnings"]))


if __name__ == "__main__":
    unittest.main()
