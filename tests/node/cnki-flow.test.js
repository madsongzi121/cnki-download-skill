"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { loadConfig, EXIT_CODES } = require("../../src/config");
const { ProjectStore } = require("../../src/storage/project-store");
const { PythonBridge } = require("../../src/bridges/python-bridge");
const { collectCatalog } = require("../../src/cnki/collector");
const { downloadPapers } = require("../../src/cnki/downloader");

function makeMinimalPdfBuffer(text = "Hello CNKI Test PDF") {
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  objects.push(`5 0 obj\n<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream\nendobj\n`);

  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, "ascii"));
    body += obj;
  }
  const xrefOffset = Buffer.byteLength(body, "ascii");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, "ascii");
}

class MockSession {
  constructor(handler) {
    this.handler = handler;
    this.emitter = new EventEmitter();
    this.calls = [];
  }
  on(event, fn) {
    this.emitter.on(event, fn);
    return () => this.emitter.off(event, fn);
  }
  emit(event, payload) {
    this.emitter.emit(event, payload);
  }
  async send(method, params = {}) {
    this.calls.push({ method, params });
    return this.handler(method, params, this);
  }
  async close() {}
}

test("collector checkpoints on captcha (exit 3) and resumes cleanly", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-collect-test-"));
  try {
    const config = loadConfig({ projectsDir: tmpDir, requestDelayMs: 0, waitForResultsMs: 500, pollIntervalMs: 50 });
    const store = new ProjectStore(tmpDir, "c1");
    await store.initProject({ topic: "mock", keywords: ["kw1", "kw2"] });

    let captchaOnKw2 = true;
    let currentUrl = "";
    const session = new MockSession((method, params) => {
      if (method === "Page.navigate") {
        currentUrl = params.url;
        return {};
      }
      if (method === "Runtime.evaluate") {
        if (params.expression.includes("nextBtn.click()")) return { result: { value: false } };
        if (currentUrl.includes(encodeURIComponent("kw1"))) {
          return {
            result: {
              value: {
                href: currentUrl,
                hasVerify: false,
                needsLogin: false,
                noData: false,
                hasNextPage: false,
                rows: [{ title: "论文一", author: "张三", journal: "装饰", date: "2025-01-01", dataType: "期刊", database: "CJFD", filename: "K1P1", detailUrl: "https://kns.cnki.net/d/1" }],
              },
            },
          };
        }
        if (currentUrl.includes(encodeURIComponent("kw2"))) {
          if (captchaOnKw2) {
            return { result: { value: { href: currentUrl, hasVerify: true, needsLogin: false, noData: false, hasNextPage: false, rows: [] } } };
          }
          return {
            result: {
              value: {
                href: currentUrl,
                hasVerify: false,
                needsLogin: false,
                noData: false,
                hasNextPage: false,
                rows: [{ title: "论文二", author: "李四", journal: "包装工程", date: "2024-06-01", dataType: "期刊", database: "CJFD", filename: "K2P1", detailUrl: "https://kns.cnki.net/d/2" }],
              },
            },
          };
        }
      }
      return {};
    });

    const first = await collectCatalog({
      session,
      store,
      config,
      keywords: ["kw1", "kw2"],
      topN: 10,
      maxPages: 1,
      resume: false,
      sleepFn: async () => {},
      log: () => {},
    });
    assert.equal(first.ok, false);
    assert.equal(first.exitCode, EXIT_CODES.CAPTCHA_REQUIRED);
    assert.equal(first.keyword, "kw2");

    const catMid = await store.loadCatalog();
    assert.equal(catMid.entries.length, 1);
    assert.equal(catMid.keywordRuns.find((r) => r.keyword === "kw2").status, "captcha_required");

    // Simulate user manually solving captcha, then resuming
    captchaOnKw2 = false;
    const second = await collectCatalog({
      session,
      store,
      config,
      keywords: ["kw1", "kw2"],
      topN: 10,
      maxPages: 1,
      resume: true,
      sleepFn: async () => {},
      log: () => {},
    });
    assert.equal(second.ok, true);
    assert.equal(second.exitCode, EXIT_CODES.OK);
    const catFinal = await store.loadCatalog();
    assert.equal(catFinal.entries.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("collector detects needsLogin and returns exit code 4", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-login-test-"));
  try {
    const config = loadConfig({ projectsDir: tmpDir, requestDelayMs: 0, waitForResultsMs: 300, pollIntervalMs: 50 });
    const store = new ProjectStore(tmpDir, "c2");
    await store.initProject({ topic: "mock", keywords: ["kw1"] });
    const session = new MockSession((method) => {
      if (method === "Runtime.evaluate") {
        return { result: { value: { href: "https://login.cnki.net/", hasVerify: false, needsLogin: true, noData: false, rows: [] } } };
      }
      return {};
    });
    const out = await collectCatalog({
      session,
      store,
      config,
      keywords: ["kw1"],
      sleepFn: async () => {},
      log: () => {},
    });
    assert.equal(out.exitCode, EXIT_CODES.LOGIN_REQUIRED);
    assert.equal(out.stoppedReason, "login");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("downloader handles verified PDF, skips existing, archives non-PDF, marks caj_only, and checkpoints captcha", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-dl-test-"));
  try {
    const config = loadConfig({
      projectsDir: tmpDir,
      requestDelayMs: 0,
      waitForResultsMs: 300,
      waitForDownloadSeconds: 5,
      pollIntervalMs: 50,
    });
    const store = new ProjectStore(tmpDir, "dl1");
    await store.initProject({ topic: "mock-dl" });
    const bridge = new PythonBridge(config);

    let currentUrl = "";
    const browserSession = new MockSession(() => ({}));
    const pageSession = new MockSession((method, params) => {
      if (method === "Page.navigate") {
        currentUrl = params.url;
        return {};
      }
      if (method === "Runtime.evaluate") {
        const isClick = params.expression.includes("pdfEl.click()");
        if (currentUrl.includes("/detail/pdf-ok")) {
          if (isClick) {
            const pdfFile = path.join(store.paths.stagingDir, "valid_paper.pdf");
            fs.writeFileSync(pdfFile, makeMinimalPdfBuffer("Valid Paper Page 1"));
            browserSession.emit("Browser.downloadWillBegin", { guid: "g1", suggestedFilename: "valid_paper.pdf" });
            browserSession.emit("Browser.downloadProgress", { guid: "g1", state: "completed" });
            return { result: { value: { ok: true, href: "https://kns.cnki.net/dl/1", text: "PDF下载" } } };
          }
          return {
            result: {
              value: {
                title: "合规PDF论文",
                authors: ["张三"],
                abstract: "摘要内容",
                keywords: ["测试"],
                journal: "装饰",
                doi: "10.1234/test.1",
                hasVerify: false,
                needsLogin: false,
                accessDenied: false,
                pdfDownload: { href: "https://kns.cnki.net/dl/1", text: "PDF下载" },
                cajDownload: null,
              },
            },
          };
        }
        if (currentUrl.includes("/detail/caj-only")) {
          return {
            result: {
              value: {
                title: "仅CAJ论文",
                authors: ["李四"],
                hasVerify: false,
                needsLogin: false,
                accessDenied: false,
                pdfDownload: null,
                cajDownload: { href: "https://kns.cnki.net/dl/caj", text: "CAJ下载" },
              },
            },
          };
        }
        if (currentUrl.includes("/detail/non-pdf")) {
          if (isClick) {
            const cajFile = path.join(store.paths.stagingDir, "unexpected.caj");
            fs.writeFileSync(cajFile, Buffer.from("KDH-FAKE-CONTENT"));
            browserSession.emit("Browser.downloadWillBegin", { guid: "g2", suggestedFilename: "unexpected.caj" });
            browserSession.emit("Browser.downloadProgress", { guid: "g2", state: "completed" });
            return { result: { value: { ok: true, href: "https://kns.cnki.net/dl/2", text: "PDF下载" } } };
          }
          return {
            result: {
              value: {
                title: "意外非PDF论文",
                hasVerify: false,
                needsLogin: false,
                accessDenied: false,
                pdfDownload: { href: "https://kns.cnki.net/dl/2", text: "PDF下载" },
                cajDownload: null,
              },
            },
          };
        }
        if (currentUrl.includes("/detail/captcha")) {
          return {
            result: { value: { title: "", hasVerify: true, needsLogin: false } },
          };
        }
      }
      return {};
    });

    const queue = [
      { cnki_id: "CJFD:PDF1", title: "合规PDF论文", detailUrl: "https://kns.cnki.net/detail/pdf-ok" },
      { cnki_id: "CJFD:CAJ1", title: "仅CAJ论文", detailUrl: "https://kns.cnki.net/detail/caj-only" },
      { cnki_id: "CJFD:NPDF1", title: "意外非PDF论文", detailUrl: "https://kns.cnki.net/detail/non-pdf" },
      { cnki_id: "CJFD:CAP1", title: "验证论文", detailUrl: "https://kns.cnki.net/detail/captcha" },
    ];

    const out = await downloadPapers({
      browserSession,
      pageSession,
      store,
      pythonBridge: bridge,
      config,
      queueItems: queue,
      skipStability: true,
      sleepFn: async () => {},
      log: () => {},
    });

    assert.equal(out.exitCode, EXIT_CODES.CAPTCHA_REQUIRED);
    const manifest = await store.loadManifest();
    assert.equal(manifest.items["CJFD:PDF1"].status, "ok");
    assert.equal(manifest.items["CJFD:PDF1"].abstract, "摘要内容");
    assert.equal(manifest.items["CJFD:PDF1"].pageCount, 1);
    assert.ok(fs.existsSync(manifest.items["CJFD:PDF1"].pdfPath));
    assert.equal(manifest.items["CJFD:CAJ1"].status, "caj_only_no_pdf");
    assert.equal(manifest.items["CJFD:NPDF1"].status, "non_pdf_archived");
    assert.ok(fs.existsSync(manifest.items["CJFD:NPDF1"].rawOtherPath));
    assert.equal(manifest.items["CJFD:CAP1"].status, "captcha_required");

    // Re-running from start should skip existing verified PDF without re-downloading
    const skipOut = await downloadPapers({
      browserSession,
      pageSession,
      store,
      pythonBridge: bridge,
      config,
      queueItems: [queue[0]],
      skipStability: true,
      sleepFn: async () => {},
      log: () => {},
    });
    assert.equal(skipOut.results[0].status, "skipped_existing");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("downloader quarantines cross-paper SHA-256 duplicate PDF as duplicate_content_suspected", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-dup-sha-test-"));
  try {
    const config = loadConfig({
      projectsDir: tmpDir,
      requestDelayMs: 0,
      waitForResultsMs: 300,
      waitForDownloadSeconds: 5,
      pollIntervalMs: 50,
    });
    const store = new ProjectStore(tmpDir, "dup1");
    await store.initProject({ topic: "dup-check" });
    const bridge = new PythonBridge(config);
    const sameBytes = makeMinimalPdfBuffer("Identical CNKI Misrouted Content");

    let currentUrl = "";
    let dlSeq = 0;
    const browserSession = new MockSession(() => ({}));
    const pageSession = new MockSession((method, params) => {
      if (method === "Page.navigate") {
        currentUrl = params.url;
        return {};
      }
      if (method === "Runtime.evaluate") {
        const isClick = params.expression.includes("pdfEl.click()");
        if (isClick) {
          dlSeq += 1;
          const fname = `paper_${dlSeq}.pdf`;
          fs.writeFileSync(path.join(store.paths.stagingDir, fname), sameBytes);
          browserSession.emit("Browser.downloadWillBegin", { guid: `dg${dlSeq}`, suggestedFilename: fname });
          browserSession.emit("Browser.downloadProgress", { guid: `dg${dlSeq}`, state: "completed" });
          return { result: { value: { ok: true, href: "https://kns.cnki.net/dl/x", text: "PDF下载" } } };
        }
        const title = currentUrl.includes("/p1") ? "论文甲" : "论文乙";
        return {
          result: {
            value: {
              title,
              hasVerify: false,
              needsLogin: false,
              accessDenied: false,
              pdfDownload: { href: "https://kns.cnki.net/dl/x", text: "PDF下载" },
              cajDownload: null,
            },
          },
        };
      }
      return {};
    });

    const out = await downloadPapers({
      browserSession,
      pageSession,
      store,
      pythonBridge: bridge,
      config,
      queueItems: [
        { cnki_id: "CJFD:DUP1", title: "论文甲", detailUrl: "https://kns.cnki.net/detail/p1" },
        { cnki_id: "CJFD:DUP2", title: "论文乙", detailUrl: "https://kns.cnki.net/detail/p2" },
      ],
      skipStability: true,
      sleepFn: async () => {},
      log: () => {},
    });

    assert.equal(out.ok, true);
    const manifest = await store.loadManifest();
    assert.equal(manifest.items["CJFD:DUP1"].status, "ok");
    assert.equal(manifest.items["CJFD:DUP2"].status, "duplicate_content_suspected");
    assert.equal(manifest.items["CJFD:DUP2"].duplicateOf, "CJFD:DUP1");
    assert.ok(fs.existsSync(manifest.items["CJFD:DUP2"].quarantinePath));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("downloader detects bar.cnki.net/bar/verify popup tab immediately and exits 3 with checkpoint", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-popup-cap-"));
  try {
    const config = loadConfig({
      projectsDir: tmpDir,
      requestDelayMs: 0,
      waitForResultsMs: 300,
      waitForDownloadSeconds: 5,
      pollIntervalMs: 50,
    });
    const store = new ProjectStore(tmpDir, "pop1");
    await store.initProject({ topic: "popup-verify" });
    const bridge = new PythonBridge(config);

    const browserSession = new MockSession(() => ({}));
    const pageSession = new MockSession((method, params) => {
      if (method === "Runtime.evaluate") {
        if (params.expression.includes("pdfEl.click()")) {
          // Simulate CNKI opening bar.cnki.net/bar/verify in a new tab after clicking PDF download
          setTimeout(() => {
            browserSession.emit("Target.targetInfoChanged", {
              targetInfo: { targetId: "popup-verify-tab", url: "https://bar.cnki.net/bar/verify/index.html?token=abc" },
            });
          }, 20);
          return { result: { value: { ok: true, href: "https://bar.cnki.net/bar/download/order?id=1", text: "PDF下载" } } };
        }
        return {
          result: {
            value: {
              title: "触发下载新标签验证的论文",
              hasVerify: false,
              needsLogin: false,
              accessDenied: false,
              pdfDownload: { href: "https://bar.cnki.net/bar/download/order?id=1", text: "PDF下载" },
              cajDownload: null,
            },
          },
        };
      }
      return {};
    });

    const out = await downloadPapers({
      browserSession,
      pageSession,
      pageTargetId: "page-main",
      store,
      pythonBridge: bridge,
      config,
      queueItems: [{ cnki_id: "CJFQ:POP1", title: "触发下载新标签验证的论文", detailUrl: "https://kns.cnki.net/detail/pop1" }],
      skipStability: true,
      sleepFn: async () => {},
      log: () => {},
    });

    assert.equal(out.exitCode, EXIT_CODES.CAPTCHA_REQUIRED);
    assert.equal(out.stoppedReason, "captcha");
    assert.equal(out.verifyTargetId, "popup-verify-tab");
    const cp = await store.loadDownloadCheckpoint();
    assert.equal(cp.status, "captcha_required");
    assert.equal(cp.nextIndex, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("downloader detects same-tab frame redirect to login and in-page login modal after click", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-same-tab-login-"));
  try {
    const config = loadConfig({
      projectsDir: tmpDir,
      requestDelayMs: 0,
      waitForResultsMs: 300,
      waitForDownloadSeconds: 5,
      pollIntervalMs: 50,
    });
    const store = new ProjectStore(tmpDir, "login_after_click");
    await store.initProject({ topic: "login-after-click" });
    const bridge = new PythonBridge(config);

    // Case 1: same-tab Page.frameNavigated redirect to fsso.cnki.net
    const browserSession1 = new MockSession(() => ({}));
    const pageSession1 = new MockSession((method, params, self) => {
      if (method === "Runtime.evaluate") {
        if (params.expression.includes("pdfEl.click()")) {
          assert.ok(params.expression.includes("'_self'"), "Expected same-tab click by default");
          setTimeout(() => {
            self.emit("Page.frameNavigated", {
              frame: { id: "f1", url: "https://fsso.cnki.net/login?returnUrl=bar" },
            });
          }, 20);
          return { result: { value: { ok: true, href: "https://bar.cnki.net/bar/download/order?id=2", text: "PDF下载", sameTab: true } } };
        }
        return {
          result: {
            value: {
              title: "点击后同标签跳登录论文",
              hasVerify: false,
              needsLogin: false,
              accessDenied: false,
              pdfDownload: { href: "https://bar.cnki.net/bar/download/order?id=2", text: "PDF下载" },
              cajDownload: null,
            },
          },
        };
      }
      return {};
    });

    const out1 = await downloadPapers({
      browserSession: browserSession1,
      pageSession: pageSession1,
      pageTargetId: "page-main",
      store,
      pythonBridge: bridge,
      config,
      queueItems: [{ cnki_id: "CJFQ:L1", title: "点击后同标签跳登录论文", detailUrl: "https://kns.cnki.net/detail/l1" }],
      skipStability: true,
      sleepFn: async () => {},
      log: () => {},
    });
    assert.equal(out1.exitCode, EXIT_CODES.LOGIN_REQUIRED);
    assert.equal(out1.stoppedReason, "login");
    assert.equal(out1.loginTargetId, "page-main");

    // Case 2: in-page login modal appears after clicking #pdfDown (detected via periodic DOM check)
    let clicked = false;
    const browserSession2 = new MockSession(() => ({}));
    const pageSession2 = new MockSession((method, params) => {
      if (method === "Runtime.evaluate") {
        if (params.expression.includes("pdfEl.click()")) {
          clicked = true;
          return { result: { value: { ok: true, href: "https://bar.cnki.net/bar/download/order?id=3", text: "PDF下载", sameTab: true } } };
        }
        if (clicked && params.expression.includes("detectVisibleLoginModal")) {
          return { result: { value: { href: "https://kns.cnki.net/detail/l2", hasVerify: false, needsLogin: true } } };
        }
        return {
          result: {
            value: {
              title: "点击后页内弹窗登录论文",
              hasVerify: false,
              needsLogin: false,
              accessDenied: false,
              pdfDownload: { href: "https://bar.cnki.net/bar/download/order?id=3", text: "PDF下载" },
              cajDownload: null,
            },
          },
        };
      }
      return {};
    });

    const out2 = await downloadPapers({
      browserSession: browserSession2,
      pageSession: pageSession2,
      pageTargetId: "page-main-2",
      store,
      pythonBridge: bridge,
      config,
      queueItems: [{ cnki_id: "CJFQ:L2", title: "点击后页内弹窗登录论文", detailUrl: "https://kns.cnki.net/detail/l2" }],
      skipStability: true,
      sleepFn: async () => {},
      log: () => {},
    });
    assert.equal(out2.exitCode, EXIT_CODES.LOGIN_REQUIRED);
    assert.equal(out2.stoppedReason, "login");
    assert.equal(out2.loginTargetId, "page-main-2");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
