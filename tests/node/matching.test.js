"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chooseConfidentRow } = require("../../src/cnki/matching");

test("prefers exact CNKI ID over title similarity", () => {
  const target = { cnki_id: "CJFD:ABC123", title: "示例论文", author: "张三", date: "2024" };
  const rows = [
    { database: "CJFD", filename: "XYZ999", title: "示例论文", author: "李四", date: "2024" },
    { database: "CJFD", filename: "ABC123", title: "示例论文（修订）", author: "张三", date: "2024" },
  ];
  const res = chooseConfidentRow(target, rows);
  assert.equal(res.matched, true);
  assert.equal(res.method, "cnki_id");
  assert.equal(res.row.filename, "ABC123");
});

test("disambiguates identical titles using author and year", () => {
  const target = { title: "服务设计研究", author: "王五", date: "2025-01-01" };
  const rows = [
    { title: "服务设计研究", author: "赵六", date: "2021-01-01", journal: "期刊A" },
    { title: "服务设计研究", author: "王五", date: "2025-01-01", journal: "期刊B" },
  ];
  const res = chooseConfidentRow(target, rows);
  assert.equal(res.matched, true);
  assert.equal(res.method, "exact_title_disambiguated");
  assert.equal(res.row.author, "王五");
});

test("NEVER falls back to first row when ambiguous", () => {
  const target = { title: "基于AHP和TOPSIS的三叉神经痛护理研究", author: "陈七", date: "2024" };
  const rows = [
    { title: "基于AHP的桥梁结构评估", author: "某甲", date: "2023" },
    { title: "基于TOPSIS的供应链优化", author: "某乙", date: "2022" },
  ];
  const res = chooseConfidentRow(target, rows);
  assert.equal(res.matched, false);
  assert.equal(res.reason, "ambiguous");
  assert.equal(res.candidates.length, 2);
});

test("returns not_found for empty rows", () => {
  const res = chooseConfidentRow({ title: "任意标题" }, []);
  assert.equal(res.matched, false);
  assert.equal(res.reason, "not_found");
});
