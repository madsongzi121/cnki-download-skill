from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from cnki_tools.citations import import_citation_file
from cnki_tools.schema import merge_catalogs


class TestCitations(unittest.TestCase):
    def test_import_refworks(self) -> None:
        text = """RT Journal Article
T1 疼痛管理服务设计研究
A1 张三
A1 李四
JF 中国疼痛医学杂志
YR 2025
VO 31
IS 2
SP 101
OP 108
AB 这是一段摘要
K1 疼痛管理; 服务设计
DO 10.1234/pain.2025.01
"""
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "rw.txt"
            p.write_text(text, encoding="utf-8")
            cat = import_citation_file(p)
            self.assertEqual(len(cat["entries"]), 1)
            e = cat["entries"][0]
            self.assertEqual(e["title"], "疼痛管理服务设计研究")
            self.assertEqual(e["journal"], "中国疼痛医学杂志")
            self.assertEqual(e["pages"], "101-108")
            self.assertEqual(e["doi"], "10.1234/pain.2025.01")

    def test_import_ris_and_csv_and_merge_dedup(self) -> None:
        ris_text = """TY  - JOUR
TI  - 数字健康交互研究
AU  - 王五
JO  - 装饰
PY  - 2024
DO  - 10.5678/zh.2024.02
KW  - 数字健康
ER  - 
"""
        csv_text = """题名,作者,来源,发表时间,文献类型,摘要,关键词,DOI
数字健康交互研究,王五,装饰,2024,期刊,更完整的CSV摘要内容,数字健康; 交互设计,10.5678/zh.2024.02
慢病管理研究,赵六,中华护理杂志,2025-03,期刊,慢病摘要,慢病; 护理,
"""
        with tempfile.TemporaryDirectory() as tmp:
            pr = Path(tmp) / "a.ris"
            pc = Path(tmp) / "b.csv"
            pr.write_text(ris_text, encoding="utf-8")
            pc.write_text(csv_text, encoding="utf-8")
            c1 = import_citation_file(pr)
            c2 = import_citation_file(pc)
            merged = merge_catalogs([c1, c2])
            self.assertEqual(len(merged["entries"]), 2)
            p1 = [x for x in merged["entries"] if x["title"] == "数字健康交互研究"][0]
            self.assertEqual(p1["abstract"], "更完整的CSV摘要内容")
            self.assertIn("交互设计", p1["keywords"])

    def test_import_noteexpress_endnote_and_xlsx(self) -> None:
        import openpyxl

        ne_text = """{Reference Type}: Journal Article
{Title}: NoteExpress 示例论文
{Author}: 张三; 李四
{Journal}: 装饰
{Year}: 2025
{Pages}: 12-19
{Keywords}: 服务设计; 体验
{DOI}: 10.1000/ne.1
"""
        en_text = """%0 Journal Article
%T EndNote 示例论文
%A 王五
%J 包装工程
%D 2024
%V 45
%N 10
%P 55-62
%K 适老化; 交互
%R 10.1000/en.2
"""
        with tempfile.TemporaryDirectory() as tmp:
            p_ne = Path(tmp) / "ne.txt"
            p_en = Path(tmp) / "en.enw"
            p_xl = Path(tmp) / "cnki.xlsx"
            p_ne.write_text(ne_text, encoding="utf-8")
            p_en.write_text(en_text, encoding="utf-8")

            wb = openpyxl.Workbook()
            ws = wb.active
            ws.append(["篇名", "作者", "文献来源", "发表时间", "摘要", "关键词", "DOI"])
            ws.append(["Excel 导出论文", "赵六", "中国疼痛医学杂志", "2025-01-10", "Excel 摘要", "疼痛; 护理", "10.1000/xl.3"])
            wb.save(str(p_xl))

            c_ne = import_citation_file(p_ne)
            c_en = import_citation_file(p_en)
            c_xl = import_citation_file(p_xl)
            self.assertEqual(c_ne["importInfo"]["format"], "noteexpress")
            self.assertEqual(c_ne["entries"][0]["title"], "NoteExpress 示例论文")
            self.assertEqual(c_en["importInfo"]["format"], "endnote")
            self.assertEqual(c_en["entries"][0]["volume"], "45")
            self.assertEqual(c_xl["importInfo"]["format"], "xlsx")
            self.assertEqual(c_xl["entries"][0]["journal"], "中国疼痛医学杂志")


if __name__ == "__main__":
    unittest.main()
