"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ProjectStore, mergeCatalogEntries } = require("../../src/storage/project-store");

test("mergeCatalogEntries deduplicates by CNKI ID and preserves matchedByKeywords", () => {
  const r1 = mergeCatalogEntries(
    null,
    [{ database: "CJFD", filename: "P001", title: "论文A", author: "张三", journal: "装饰", date: "2024-03", matchedByKeywords: ["词1"] }],
    { requestedKeywords: ["词1", "词2"], keywordRun: { keyword: "词1", status: "completed", rawHits: 1 } },
  );
  assert.equal(r1.addedCount, 1);

  const r2 = mergeCatalogEntries(
    r1.catalog,
    [
      { database: "cjfd", filename: "P001", title: "论文A", abstract: "更完整的摘要信息", matchedByKeywords: ["词2"] },
      { database: "CJFD", filename: "P002", title: "论文B", author: "李四", journal: "包装工程", date: "2025-01", matchedByKeywords: ["词2"] },
    ],
    { keywordRun: { keyword: "词2", status: "completed", rawHits: 2 } },
  );
  assert.equal(r2.addedCount, 1);
  assert.equal(r2.catalog.entries.length, 2);
  const p1 = r2.catalog.entries.find((e) => e.cnki_id === "CJFD:P001");
  assert.deepEqual(p1.matchedByKeywords, ["词1", "词2"]);
  assert.equal(p1.abstract, "更完整的摘要信息");
});

test("ProjectStore atomic writes and checkpoints isolate project directories", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-store-test-"));
  try {
    const store = new ProjectStore(tmpDir, "demo-1");
    await store.initProject({ topic: "测试选题", keywords: ["k1", "k2"] });
    await store.saveCollectCheckpoint({ status: "captcha_required", keywords: ["k1", "k2"], keywordIndex: 1, nextPage: 2 });
    const cp = await store.loadCollectCheckpoint();
    assert.equal(cp.status, "captcha_required");
    assert.equal(cp.keywordIndex, 1);
    assert.equal(cp.nextPage, 2);
    assert.ok(fs.existsSync(store.paths.stagingDir));
    assert.ok(fs.existsSync(store.paths.papersDir));
    assert.ok(fs.existsSync(store.paths.rawOtherDir));
    assert.ok(fs.existsSync(store.paths.quarantineDir));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
