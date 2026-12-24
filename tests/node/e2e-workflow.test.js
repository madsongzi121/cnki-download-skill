"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { MockCdpServer } = require("./helpers/mock-cdp-server");

const REPO_ROOT = path.resolve(__dirname, "../..");
const CLI = path.join(REPO_ROOT, "bin", "cnki-research.js");
const PYTHON_DIR = path.join(REPO_ROOT, "python");

function execAsync(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { encoding: "utf8", maxBuffer: 20 * 1024 * 1024, ...opts },
      (error, stdout, stderr) => {
        resolve({
          status: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          stdout: stdout || "",
          stderr: stderr || "",
        });
      },
    );
  });
}

function runCli(args, env = {}, cwd = REPO_ROOT) {
  return execAsync(process.execPath, [CLI, ...args], {
    cwd,
    env: { ...process.env, ...env },
  });
}

function makePdfBuffer(pageTexts) {
  const objects = [];
  const addObj = (body) => {
    const id = objects.length + 1;
    objects.push(`${id} 0 obj\n${body}\nendobj\n`);
    return id;
  };
  addObj("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push(""); // placeholder for Pages
  const fontId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pageIds = [];
  for (const text of pageTexts) {
    const safe = text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
    const cid = addObj(`<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`);
    const pid = addObj(
      `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> /MediaBox [0 0 612 792] /Contents ${cid} 0 R >>`,
    );
    pageIds.push(pid);
  }
  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(" ")}] /Count ${pageIds.length} >>\nendobj\n`;
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, "ascii"));
    body += obj;
  }
  const xrefPos = Buffer.byteLength(body, "ascii");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, "ascii");
}

test("Scenario A: Path B E2E covers all 7 citation formats, round-trip export, all 6 note formats, and review bundle", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-e2e-pathb-"));
  try {
    const tmpProjects = path.join(tmpRoot, "projects");
    const env = { CNKI_PROJECTS_DIR: tmpProjects };

    // 1. doctor
    const doc = await runCli(["doctor", "--json"], env);
    assert.equal(doc.status, 0, doc.stderr);
    const diag = JSON.parse(doc.stdout);
    assert.equal(diag.ok, true);
    for (const c of diag.checks) {
      assert.equal(c.ok, true, `Doctor check failed: ${c.name} -> ${c.detail}`);
    }

    // 2. init
    const kwFile = path.join(tmpRoot, "keywords.txt");
    fs.writeFileSync(kwFile, "# 注释行\n疼痛管理\n服务设计\n", "utf8");
    const initRes = await runCli(
      [
        "init", "pathb_e2e",
        "--topic", "疼痛管理与服务设计",
        "--keywords-file", kwFile,
        "--group", "服务设计,交互设计",
        "--group", "疼痛,护理,医疗",
      ],
      env,
    );
    assert.equal(initRes.status, 0, initRes.stderr);

    // 3. Prepare all 7 citation formats (with an intentional duplicate across RIS and CSV to test merge enrichment)
    const files = {
      refworks: path.join(tmpRoot, "c1.txt"),
      ris: path.join(tmpRoot, "c2.ris"),
      noteexpress: path.join(tmpRoot, "c3.net"),
      endnote: path.join(tmpRoot, "c4.enw"),
      csv: path.join(tmpRoot, "c5.csv"),
      xlsx: path.join(tmpRoot, "c6.xlsx"),
      json: path.join(tmpRoot, "c7.json"),
    };
    fs.writeFileSync(
      files.refworks,
      [
        "RT Journal Article",
        "T1 疼痛护理|服务蓝图研究",
        "A1 张三",
        "JF 中国疼痛医学杂志",
        "YR 2025",
        "FD 2025-03-01",
        "VO 31",
        "IS 3",
        "SP 10",
        "OP 18",
        "AB 基于服务蓝图优化疼痛门诊护理。",
        "K1 疼痛管理; 服务设计",
        "DO 10.1000/e2e.1",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      files.ris,
      [
        "TY  - JOUR",
        "TI  - 智慧医疗交互体验综述",
        "AU  - 王五",
        "JO  - 装饰",
        "PY  - 2024",
        "DA  - 2024-06-10",
        "DO  - 10.1000/e2e.2",
        "AB  - 简短摘要",
        "KW  - 智慧医疗",
        "ER  - ",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      files.noteexpress,
      [
        "{Reference Type}: Journal Article",
        "{Title}: 慢病随访服务设计实证",
        "{Author}: 赵六",
        "{Journal}: 中华护理杂志",
        "{Year}: 2023",
        "{Pages}: 45-52",
        "{Keywords}: 慢病; 护理; 服务设计",
        "{DOI}: 10.1000/e2e.3",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      files.endnote,
      [
        "%0 Journal Article",
        "%T 患者体验评价量表研究",
        "%A 孙七",
        "%J 中国医院管理",
        "%D 2024-09-01",
        "%V 44",
        "%N 9",
        "%P 22-28",
        "%K 患者体验; 医疗",
        "%R 10.1000/e2e.4",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      files.csv,
      [
        "题名,作者,来源,发表时间,文献类型,摘要,关键词,DOI",
        "智慧医疗交互体验综述,王五,装饰,2024-06-10,期刊,这是更完整的智慧医疗交互体验综述CSV摘要内容,智慧医疗; 交互设计,10.1000/e2e.2",
        "医院导诊信息可视化研究,周八,自定义核心刊,2025-01-15,期刊,导诊可视化摘要,信息可视化; 医疗,10.1000/e2e.5",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      files.json,
      JSON.stringify([
        {
          cnki_id: "CDMD:THESIS1",
          title: "三叉神经痛护理路径硕士论文",
          author: "钱九",
          journal: "某医科大学",
          date: "2022-05-01",
          type: "硕士",
          keywords: ["疼痛", "护理"],
        },
      ], null, 2),
      "utf8",
    );

    // Create .xlsx citation export + .docx/.xlsx E-Study notes via Python
    const customJournals = path.join(tmpRoot, "custom_core.csv");
    fs.writeFileSync(customJournals, "journal,tiers,disciplines\n自定义核心刊,T1/自建,设计医学\n", "utf8");

    const noteDocxTable = path.join(tmpRoot, "n_table.docx");
    const noteDocxPara = path.join(tmpRoot, "n_para.docx");
    const noteXlsx = path.join(tmpRoot, "n_sheet.xlsx");
    const noteMd = path.join(tmpRoot, "n_md.md");
    const noteTxt = path.join(tmpRoot, "n_txt.txt");
    const noteHtml = path.join(tmpRoot, "n_html.html");
    const noteJson = path.join(tmpRoot, "n_json.json");

    const pyGen = await execAsync("python3", [
      "-c",
      `
import openpyxl
from docx import Document
wb = openpyxl.Workbook()
ws = wb.active
ws.append(["篇名", "作者", "文献来源", "发表时间", "文献类型", "摘要", "关键词", "DOI"])
ws.append(["适老化镇痛设备交互设计", "吴十", "包装工程", "2025-02-01", "期刊", "适老化镇痛交互设计实证", "适老化; 交互设计; 疼痛", "10.1000/e2e.6"])
wb.save(${JSON.stringify(files.xlsx)})

d1 = Document()
t = d1.add_table(rows=2, cols=5)
for i, h in enumerate(["题名", "摘录", "笔记", "标签", "页码"]):
    t.rows[0].cells[i].text = h
for i, v in enumerate(["疼痛护理|服务蓝图研究", "服务蓝图缩短候诊时长35%", "结论明确 #结论 #服务蓝图", "结论; 服务蓝图; 疼痛管理", "第4页"]):
    t.rows[1].cells[i].text = v
d1.save(${JSON.stringify(noteDocxTable)})

d2 = Document()
d2.add_heading("1. 智慧医疗交互体验综述", level=2)
d2.add_paragraph("摘录：筛选近十年核心文献共68篇。")
d2.add_paragraph("笔记：研究方法多为定性分析，缺少对照实验。")
d2.add_paragraph("标签：方法; 智慧医疗")
d2.add_paragraph("页码：6")
d2.save(${JSON.stringify(noteDocxPara)})

wb2 = openpyxl.Workbook()
ws2 = wb2.active
ws2.append(["文献题名", "原文摘录", "批注", "标签", "页码"])
ws2.append(["慢病随访服务设计实证", "研究样本仅来自单一三甲医院", "局限性显著", "局限; 慢病随访", "9"])
wb2.save(${JSON.stringify(noteXlsx)})
`,
    ]);
    assert.equal(pyGen.status, 0, pyGen.stderr);

    fs.writeFileSync(
      noteMd,
      "## 患者体验评价量表研究\n> 如何构建兼顾效率与共情的门诊评价量表？ [p.3]\n- 关键研究问题 #研究问题 #患者体验\n",
      "utf8",
    );
    fs.writeFileSync(
      noteTxt,
      "【题名】医院导诊信息可视化研究\n【摘录】高对比度色彩编码提升老年人识别率。\n【批注】结论可直接支撑界面原则\n【标签】结论; 信息可视化\n【页码】p.7\n",
      "utf8",
    );
    fs.writeFileSync(
      noteHtml,
      "<html><body><table><tr><th>题名</th><th>摘录</th><th>笔记</th><th>标签</th><th>页码</th></tr>"
        + "<tr><td>适老化镇痛设备交互设计</td><td>大按键误触率下降20%</td><td>方法可复现</td><td>方法; 适老化</td><td>p.5</td></tr></table></body></html>",
      "utf8",
    );
    fs.writeFileSync(
      noteJson,
      JSON.stringify({
        notes: [
          { doi: "10.1000/e2e.1", quote: "DOI直接关联的补充摘录", comment: "研究问题补充 #研究问题", tags: ["研究问题", "疼痛管理"], page: "p.2" },
          { paper_title: "完全不存在的无关文献XYZ", quote: "不应误绑", comment: "保持未关联", tags: ["无关"], page: "p.1" },
        ],
      }, null, 2),
      "utf8",
    );

    // Import all 7 formats
    for (const [fmtName, fpath] of Object.entries(files)) {
      const imp = await runCli(["import", "pathb_e2e", "--file", fpath], env);
      assert.equal(imp.status, 0, `import failed for ${fmtName}: ${imp.stderr}`);
    }

    const catalogPath = path.join(tmpProjects, "pathb_e2e", "catalog.json");
    const cat = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
    // 8 rows total minus 1 duplicate (RIS + CSV share DOI 10.1000/e2e.2) = 7 unique papers
    assert.equal(cat.entries.length, 7);
    const enriched = cat.entries.find((e) => e.doi === "10.1000/e2e.2");
    assert.match(enriched.abstract, /更完整的智慧医疗交互体验综述CSV摘要内容/);
    assert.ok(enriched.keywords.includes("交互设计"));

    // 4. rank with custom core journal file + round-trip check
    const rankFull = await runCli(["rank", "pathb_e2e", "--journals-file", customJournals], env);
    assert.equal(rankFull.status, 0, rankFull.stderr);
    const rankJson = JSON.parse(rankFull.stdout);
    assert.equal(rankJson.count, 7);
    assert.equal(rankJson.coreCount, 6); // 5 built-in core + 1 custom core; only master thesis is non-core
    const md = fs.readFileSync(rankJson.markdownPath, "utf8");
    assert.ok(md.includes("疼痛护理\\|服务蓝图研究"));
    assert.ok(md.includes("## 一、核心期刊"));
    assert.ok(md.includes("## 三、硕博论文与会议"));
    assert.equal((md.match(/## 三、/g) || []).length, 1);

    // Check date descending within same relevance: 2025-02-01 (包装工程) before 2024-06-10 (装饰) etc.
    const rankedData = JSON.parse(fs.readFileSync(rankJson.jsonPath, "utf8"));
    for (let i = 0; i < rankedData.entries.length - 1; i += 1) {
      const a = rankedData.entries[i];
      const b = rankedData.entries[i + 1];
      if (a.tier === b.tier && a.relevanceScore === b.relevanceScore) {
        assert.ok((a.date || "") >= (b.date || ""), `Expected date desc: ${a.date} >= ${b.date}`);
      }
    }

    // Round-trip re-import of estudy_import.ris and estudy_import_refworks.txt
    assert.ok(fs.existsSync(rankJson.estudyRisPath));
    assert.ok(fs.existsSync(rankJson.estudyRefworksPath));
    const rtOutRis = path.join(tmpRoot, "rt_ris.json");
    const rtOutRw = path.join(tmpRoot, "rt_rw.json");
    const pyEnv = { ...process.env, PYTHONPATH: PYTHON_DIR };
    const rt1 = await execAsync("python3", ["-m", "cnki_tools", "import-citations", "--file", rankJson.estudyRisPath, "--output", rtOutRis], { env: pyEnv });
    const rt2 = await execAsync("python3", ["-m", "cnki_tools", "import-citations", "--file", rankJson.estudyRefworksPath, "--output", rtOutRw], { env: pyEnv });
    assert.equal(rt1.status, 0, rt1.stderr);
    assert.equal(rt2.status, 0, rt2.stderr);
    assert.equal(JSON.parse(rt1.stdout).totalCount, 7);
    assert.equal(JSON.parse(rt2.stdout).totalCount, 7);

    // Filtered rank (--core-only --min-year 2024 --limit 3)
    const rankFiltered = await runCli(["rank", "pathb_e2e", "--journals-file", customJournals, "--core-only", "--min-year", "2024", "--limit", "3"], env);
    assert.equal(rankFiltered.status, 0, rankFiltered.stderr);
    assert.equal(JSON.parse(rankFiltered.stdout).count, 3);

    // 5. audit (text + json)
    const auditText = await runCli(["audit", "pathb_e2e", "--journals-file", customJournals], env);
    assert.equal(auditText.status, 0, auditText.stderr);
    assert.match(auditText.stdout, /全面性审核报告（共 7 篇）/);
    const auditJsonRes = await runCli(["audit", "pathb_e2e", "--journals-file", customJournals, "--json"], env);
    assert.equal(auditJsonRes.status, 0, auditJsonRes.stderr);
    const auditObj = JSON.parse(auditJsonRes.stdout);
    assert.equal(auditObj.corePaperCount, 6);
    assert.ok(fs.existsSync(path.join(tmpProjects, "pathb_e2e", "reports", "audit_report.md")));
    assert.ok(fs.existsSync(path.join(tmpProjects, "pathb_e2e", "reports", "audit_report.json")));

    // 6. import-notes (all 6 formats + unmatched + repeat dedup)
    const allNoteFiles = [noteDocxTable, noteDocxPara, noteXlsx, noteMd, noteTxt, noteHtml, noteJson];
    const impNotesArgs = ["import-notes", "pathb_e2e", ...allNoteFiles.flatMap((f) => ["--file", f])];
    const impN1 = await runCli(impNotesArgs, env);
    assert.equal(impN1.status, 0, impN1.stderr);
    const n1 = JSON.parse(impN1.stdout);
    assert.equal(n1.total, 8);
    assert.equal(n1.matched, 7);
    assert.equal(n1.unmatched, 1);
    assert.equal(n1.papersWithNotes, 6);

    // Repeat identical import -> must add 0
    const impN2 = await runCli(impNotesArgs, env);
    assert.equal(impN2.status, 0, impN2.stderr);
    const n2 = JSON.parse(impN2.stdout);
    assert.equal(n2.added, 0);
    assert.equal(n2.total, 8);

    // 7. review-prep
    const rev = await runCli(["review-prep", "pathb_e2e"], env);
    assert.equal(rev.status, 0, rev.stderr);
    const revJson = JSON.parse(rev.stdout);
    assert.equal(revJson.count, 7);
    assert.equal(revJson.withNotesCount, 6);
    assert.equal(revJson.metadataOnlyCount, 1); // only master thesis has no note
    assert.equal(revJson.unmatchedNotesCount, 1);

    const matrix = fs.readFileSync(revJson.evidenceMatrixPath, "utf8");
    assert.match(matrix, /note_0001/);
    assert.match(matrix, /服务蓝图缩短候诊时长35%/);
    const clusters = fs.readFileSync(revJson.thematicClustersPath, "utf8");
    assert.match(clusters, /## 疼痛管理/);
    assert.match(clusters, /## 服务蓝图/);
    const outline = fs.readFileSync(revJson.reviewOutlinePath, "utf8");
    assert.match(outline, /## 一、研究背景与检索筛选概况/);
    assert.match(outline, /### 3\.1 主要研究问题/);
    assert.match(outline, /### 3\.2 研究方法与样本特征/);
    assert.match(outline, /### 3\.3 主要结论汇总/);
    assert.match(outline, /## 四、现有研究局限与未来展望/);
    assert.match(outline, /## 五、参考文献（GB\/T 7714-2015）/);
    const bundle = fs.readFileSync(revJson.bundlePath, "utf8");
    assert.match(bundle, /未关联研学笔记预警/);
    assert.match(bundle, /完全不存在的无关文献XYZ/);
    assert.match(bundle, /三叉神经痛护理路径硕士论文/);

    // 8. status (json + text)
    const stJson = await runCli(["status", "pathb_e2e", "--json"], env);
    assert.equal(stJson.status, 0, stJson.stderr);
    const st = JSON.parse(stJson.stdout);
    assert.equal(st.catalogCount, 7);
    assert.equal(st.notesTotal, 8);
    assert.equal(st.notesMatched, 7);
    assert.equal(st.notesUnmatched, 1);
    assert.equal(st.papersWithNotes, 6);
    const stText = await runCli(["status", "pathb_e2e"], env);
    assert.equal(stText.status, 0, stText.stderr);
    assert.match(stText.stdout, /研学笔记: 8 条/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Scenario B: Path A E2E over real local RFC 6455 Mock CDP server (collect resume, login exit 4, dry-run, PDF/dup/corrupt/caj/captcha resume, extract, hybrid review-prep)", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-e2e-patha-"));
  const validPdf1 = makePdfBuffer([
    "Page one of empirical service design study with sufficient characters for extraction.",
    "Page two continues findings on pain management clinical workflow and patient comfort.",
  ]);
  const blankScanPdf = makePdfBuffer([""]);
  const validPdf6 = makePdfBuffer([
    "Sixth paper downloaded after manual captcha completion and resume command execution.",
  ]);

  let stagingDirFromCdp = null;
  let currentUrl = "";
  let currentPageNum = 1;
  let captchaOnKw1Page2 = true;
  let loginMode = false;
  let captchaOnDetail6 = true;
  let dlSeq = 0;
  const windowActions = [];

  const mock = new MockCdpServer(({ targetPath, method, params, server }) => {
    if (method === "Browser.setDownloadBehavior") {
      stagingDirFromCdp = params.downloadPath;
      return {};
    }
    if (method === "Browser.getWindowForTarget") {
      return { windowId: 101 };
    }
    if (method === "Browser.setWindowBounds") {
      windowActions.push({ method, windowId: params.windowId, windowState: params.bounds && params.bounds.windowState });
      return {};
    }
    if (method === "Target.activateTarget") {
      windowActions.push({ method, targetId: params.targetId });
      return {};
    }
    if (method === "Target.setDiscoverTargets" || method === "Page.bringToFront") {
      windowActions.push({ method });
      return {};
    }
    if (method === "Page.enable" || method === "Runtime.enable") return {};
    if (method === "Page.navigate") {
      currentUrl = params.url || "";
      currentPageNum = 1;
      server.pageUrl = currentUrl;
      return {};
    }
    if (method === "Runtime.evaluate") {
      const expr = params.expression || "";
      // Click next page
      if (expr.includes("nextBtn.click()")) {
        if (currentUrl.includes(encodeURIComponent("kw1")) && currentPageNum === 1) {
          currentPageNum = 2;
          return { result: { value: true } };
        }
        return { result: { value: false } };
      }
      // Click PDF download link on detail page
      if (expr.includes("pdfEl.click()")) {
        assert.ok(stagingDirFromCdp, "Browser.setDownloadBehavior must configure isolated stagingDir");
        dlSeq += 1;
        const gid = `dl_${dlSeq}`;
        let fname = `paper_${dlSeq}.pdf`;
        let bytes = validPdf1;
        if (currentUrl.includes("/detail/p1")) {
          fname = "p1_valid.pdf";
          bytes = validPdf1;
        } else if (currentUrl.includes("/detail/p2")) {
          fname = "p2_scan.pdf";
          bytes = blankScanPdf;
        } else if (currentUrl.includes("/detail/p4")) {
          fname = "p4_corrupt.pdf";
          bytes = Buffer.from("CORRUPT-NOT-A-PDF-HEADER");
        } else if (currentUrl.includes("/detail/p5")) {
          fname = "p5_dup.pdf";
          bytes = validPdf1; // identical SHA-256 to p1!
        } else if (currentUrl.includes("/detail/p6")) {
          fname = "p6_resumed.pdf";
          bytes = validPdf6;
        }
        fs.writeFileSync(path.join(stagingDirFromCdp, fname), bytes);
        setTimeout(() => {
          server.sendEvent("/devtools/browser", "Browser.downloadWillBegin", {
            guid: gid,
            suggestedFilename: fname,
          });
          server.sendEvent("/devtools/browser", "Browser.downloadProgress", {
            guid: gid,
            state: "completed",
          });
        }, 25);
        return { result: { value: { ok: true, href: `${currentUrl}/pdf`, text: "PDF下载" } } };
      }
      // Detail page state probe
      if (currentUrl.includes("/detail/")) {
        if (currentUrl.includes("/detail/p6") && captchaOnDetail6) {
          return { result: { value: { href: currentUrl, title: "", hasVerify: true, needsLogin: false } } };
        }
        const meta = {
          "/detail/p1": { title: "论文1正常PDF", abstract: "第一篇详情摘要", doi: "10.2000/a.1", pdfDownload: { href: "https://kns.cnki.net/dl/1", text: "PDF下载" } },
          "/detail/p2": { title: "论文2扫描PDF", abstract: "第二篇扫描摘要", doi: "10.2000/a.2", pdfDownload: { href: "https://kns.cnki.net/dl/2", text: "PDF下载" } },
          "/detail/p3": { title: "论文3仅CAJ", abstract: "第三篇仅CAJ", doi: "10.2000/a.3", pdfDownload: null, cajDownload: { href: "https://kns.cnki.net/dl/caj", text: "CAJ下载" } },
          "/detail/p4": { title: "论文4损坏PDF", abstract: "", doi: "10.2000/a.4", pdfDownload: { href: "https://kns.cnki.net/dl/4", text: "PDF下载" } },
          "/detail/p5": { title: "论文5重复SHA", abstract: "", doi: "10.2000/a.5", pdfDownload: { href: "https://kns.cnki.net/dl/5", text: "PDF下载" } },
          "/detail/p6": { title: "论文6续传PDF", abstract: "第六篇续传摘要", doi: "10.2000/a.6", pdfDownload: { href: "https://kns.cnki.net/dl/6", text: "PDF下载" } },
        };
        const hit = Object.entries(meta).find(([k]) => currentUrl.includes(k));
        return {
          result: {
            value: {
              href: currentUrl,
              hasVerify: false,
              needsLogin: false,
              accessDenied: false,
              authors: ["作者A"],
              keywords: ["测试"],
              journal: "装饰",
              cajDownload: null,
              ...(hit ? hit[1] : { title: "未知", pdfDownload: null }),
            },
          },
        };
      }
      // Search page state probe
      if (loginMode) {
        return { result: { value: { href: "https://login.cnki.net/", hasVerify: false, needsLogin: true, noData: false, hasNextPage: false, rows: [] } } };
      }
      if (currentUrl.includes(encodeURIComponent("kw1"))) {
        if (currentPageNum === 1) {
          return {
            result: {
              value: {
                href: currentUrl,
                hasVerify: false,
                needsLogin: false,
                noData: false,
                hasNextPage: true,
                rows: [
                  { title: "采集论文1", author: "甲", journal: "装饰", date: "2025-01-01", dataType: "期刊", database: "CJFD", filename: "C1", detailUrl: "https://kns.cnki.net/detail/p1" },
                  { title: "采集论文2", author: "乙", journal: "包装工程", date: "2024-05-01", dataType: "期刊", database: "CJFD", filename: "C2", detailUrl: "https://kns.cnki.net/detail/p2" },
                ],
              },
            },
          };
        }
        if (captchaOnKw1Page2) {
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
              rows: [{ title: "采集论文3", author: "丙", journal: "中国疼痛医学杂志", date: "2025-02-01", dataType: "期刊", database: "CJFD", filename: "C3", detailUrl: "https://kns.cnki.net/detail/p3" }],
            },
          },
        };
      }
      if (currentUrl.includes(encodeURIComponent("kw2"))) {
        return {
          result: {
            value: {
              href: currentUrl,
              hasVerify: false,
              needsLogin: false,
              noData: false,
              hasNextPage: false,
              rows: [
                // Overlaps with C1 to verify matchedByKeywords preserves both kw1 & kw2
                { title: "采集论文1", author: "甲", journal: "装饰", date: "2025-01-01", dataType: "期刊", database: "CJFD", filename: "C1", detailUrl: "https://kns.cnki.net/detail/p1" },
                { title: "采集论文4", author: "丁", journal: "中华护理杂志", date: "2023-08-01", dataType: "期刊", database: "CJFD", filename: "C4", detailUrl: "https://kns.cnki.net/detail/p4" },
              ],
            },
          },
        };
      }
    }
    return { targetPath };
  });

  const { port } = await mock.start();
  try {
    const tmpProjects = path.join(tmpRoot, "projects");
    const env = { CNKI_PROJECTS_DIR: tmpProjects, CNKI_NO_OS_ACTIVATE: "1", CNKI_AUTO_WAIT_ON_PAUSE: "0" };

    // 1. open-browser detects existing CDP port cleanly and reveals window
    windowActions.length = 0;
    const ob = await runCli(["open-browser", "--port", String(port)], env);
    assert.equal(ob.status, 0, ob.stderr);
    assert.match(ob.stdout, /"alreadyRunning": true/);
    assert.match(ob.stdout, /"revealed": true/);
    assert.ok(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "normal"));

    // 2. init + collect (runs minimized by default; captcha on kw1 page 2 -> reveals window + exit 3)
    const kwFile = path.join(tmpRoot, "kw.txt");
    fs.writeFileSync(kwFile, "kw1\nkw2\n", "utf8");
    assert.equal((await runCli(["init", "patha_e2e", "--topic", "路径A端到端", "--keywords-file", kwFile], env)).status, 0);

    windowActions.length = 0;
    const c1 = await runCli(["collect", "patha_e2e", "--top-n", "10", "--max-pages", "2", "--delay-ms", "1", "--no-notify", "--port", String(port)], env);
    assert.equal(c1.status, 3, `Expected exit 3 on captcha, got ${c1.status}: ${c1.stdout} ${c1.stderr}`);
    assert.match(c1.stdout, /"windowRevealed": true/);
    assert.ok(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "minimized"));
    assert.ok(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "normal"));
    assert.ok(windowActions.some((a) => a.method === "Target.activateTarget" && a.targetId === "page-1"));
    const cp = JSON.parse(fs.readFileSync(path.join(tmpProjects, "patha_e2e", "state", "collect_checkpoint.json"), "utf8"));
    assert.equal(cp.status, "captcha_required");
    assert.equal(cp.nextPage, 2);

    // 3. solve captcha -> collect --resume -> stays minimized and NEVER restores to normal on success
    captchaOnKw1Page2 = false;
    windowActions.length = 0;
    const c2 = await runCli(["collect", "patha_e2e", "--resume", "--delay-ms", "1", "--no-notify", "--port", String(port)], env);
    assert.equal(c2.status, 0, `${c2.stdout} ${c2.stderr}`);
    assert.ok(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "minimized"));
    assert.equal(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "normal"), false);
    const cat = JSON.parse(fs.readFileSync(path.join(tmpProjects, "patha_e2e", "catalog.json"), "utf8"));
    assert.equal(cat.entries.length, 4);
    assert.deepEqual(cat.entries.find((e) => e.cnki_id === "CJFD:C1").matchedByKeywords, ["kw1", "kw2"]);

    // 4. login required check -> reveals window + exit 4
    loginMode = true;
    const cLogin = await runCli(["init", "patha_login", "--topic", "login", "--keywords-file", kwFile], env);
    assert.equal(cLogin.status, 0);
    windowActions.length = 0;
    const lRes = await runCli(["collect", "patha_login", "--delay-ms", "1", "--no-notify", "--port", String(port)], env);
    assert.equal(lRes.status, 4, `Expected exit 4 on login, got ${lRes.status}`);
    assert.match(lRes.stdout, /"windowRevealed": true/);
    assert.ok(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "normal"));
    loginMode = false;

    // 5. prepare 6-item queue and test dry-run + full download + captcha exit 3 + resume + skip existing
    const queuePath = path.join(tmpRoot, "queue6.json");
    fs.writeFileSync(
      queuePath,
      JSON.stringify({
        items: [
          { cnki_id: "CJFD:P1", title: "论文1正常PDF", detailUrl: "https://kns.cnki.net/detail/p1", journal: "装饰", date: "2025-01" },
          { cnki_id: "CJFD:P2", title: "论文2扫描PDF", detailUrl: "https://kns.cnki.net/detail/p2", journal: "装饰", date: "2025-01" },
          { cnki_id: "CJFD:P3", title: "论文3仅CAJ", detailUrl: "https://kns.cnki.net/detail/p3", journal: "装饰", date: "2025-01" },
          { cnki_id: "CJFD:P4", title: "论文4损坏PDF", detailUrl: "https://kns.cnki.net/detail/p4", journal: "装饰", date: "2025-01" },
          { cnki_id: "CJFD:P5", title: "论文5重复SHA", detailUrl: "https://kns.cnki.net/detail/p5", journal: "装饰", date: "2025-01" },
          { cnki_id: "CJFD:P6", title: "论文6续传PDF", detailUrl: "https://kns.cnki.net/detail/p6", journal: "装饰", date: "2025-01" },
        ],
      }),
      "utf8",
    );

    const dry = await runCli(["download", "patha_e2e", "--queue", queuePath, "--dry-run", "--limit", "3", "--delay-ms", "1", "--no-notify", "--port", String(port)], env);
    assert.equal(dry.status, 0, `${dry.stdout} ${dry.stderr}`);
    assert.equal(fs.readdirSync(path.join(tmpProjects, "patha_e2e", "papers")).length, 0);
    const dryManifest = JSON.parse(fs.readFileSync(path.join(tmpProjects, "patha_e2e", "manifest.json"), "utf8"));
    assert.equal(dryManifest.items["CJFD:P1"].status, "dry_run_pdf_available");
    assert.equal(dryManifest.items["CJFD:P3"].status, "caj_only_no_pdf");

    windowActions.length = 0;
    const dl1 = await runCli(["download", "patha_e2e", "--queue", queuePath, "--delay-ms", "1", "--no-notify", "--port", String(port)], env);
    assert.equal(dl1.status, 3, `Expected exit 3 on detail captcha, got ${dl1.status}: ${dl1.stdout} ${dl1.stderr}`);
    assert.match(dl1.stdout, /"windowRevealed": true/);
    assert.ok(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "minimized"));
    assert.ok(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "normal"));
    const dlCp = JSON.parse(fs.readFileSync(path.join(tmpProjects, "patha_e2e", "state", "download_checkpoint.json"), "utf8"));
    assert.equal(dlCp.nextIndex, 5);
    assert.equal(path.resolve(stagingDirFromCdp), path.resolve(path.join(tmpProjects, "patha_e2e", "downloads_staging")));

    captchaOnDetail6 = false;
    windowActions.length = 0;
    const dl2 = await runCli(["download", "patha_e2e", "--queue", queuePath, "--resume", "--delay-ms", "1", "--no-notify", "--port", String(port)], env);
    assert.equal(dl2.status, 0, `${dl2.stdout} ${dl2.stderr}`);
    assert.match(dl2.stdout, /"windowRevealed": false/);
    assert.ok(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "minimized"));
    assert.equal(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "normal"), false);

    // --visible explicitly skips minimize and reveals window
    windowActions.length = 0;
    const dlVisible = await runCli(["download", "patha_e2e", "--queue", queuePath, "--limit", "1", "--visible", "--delay-ms", "1", "--no-notify", "--port", String(port)], env);
    assert.equal(dlVisible.status, 0, dlVisible.stderr);
    assert.equal(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "minimized"), false);
    assert.ok(windowActions.some((a) => a.method === "Browser.setWindowBounds" && a.windowState === "normal"));

    const manifest = JSON.parse(fs.readFileSync(path.join(tmpProjects, "patha_e2e", "manifest.json"), "utf8"));
    assert.equal(manifest.items["CJFD:P1"].status, "ok");
    assert.equal(manifest.items["CJFD:P1"].pageCount, 2);
    assert.equal(manifest.items["CJFD:P1"].abstract, "第一篇详情摘要");
    assert.equal(manifest.items["CJFD:P2"].status, "ok");
    assert.equal(manifest.items["CJFD:P3"].status, "caj_only_no_pdf");
    assert.equal(manifest.items["CJFD:P4"].status, "invalid_pdf");
    assert.ok(fs.existsSync(manifest.items["CJFD:P4"].quarantinePath));
    assert.equal(manifest.items["CJFD:P5"].status, "duplicate_content_suspected");
    assert.equal(manifest.items["CJFD:P5"].duplicateOf, "CJFD:P1");
    assert.ok(fs.existsSync(manifest.items["CJFD:P5"].quarantinePath));
    assert.equal(manifest.items["CJFD:P6"].status, "ok");

    // Re-running from start skips existing valid PDFs (no new download for P1/P2/P6)
    const seqBefore = dlSeq;
    const dl3 = await runCli(["download", "patha_e2e", "--queue", queuePath, "--limit", "2", "--delay-ms", "1", "--no-notify", "--port", String(port)], env);
    assert.equal(dl3.status, 0, dl3.stderr);
    assert.equal(dlSeq, seqBefore);

    // 6. extract PDFs -> verify [p.1]/[p.2] and needsOcr flag on blank scan PDF
    const ext = await runCli(["extract", "patha_e2e"], env);
    assert.equal(ext.status, 0, `${ext.stdout} ${ext.stderr}`);
    const extObj = JSON.parse(ext.stdout);
    assert.equal(extObj.extracted, 3);
    assert.equal(extObj.needsOcr, 1);
    const updatedManifest = JSON.parse(fs.readFileSync(path.join(tmpProjects, "patha_e2e", "manifest.json"), "utf8"));
    const p1Md = fs.readFileSync(updatedManifest.items["CJFD:P1"].extractedMdPath, "utf8");
    assert.match(p1Md, /## \[p\.1\]/);
    assert.match(p1Md, /## \[p\.2\]/);
    assert.equal(updatedManifest.items["CJFD:P2"].needsOcr, true);

    // 7. hybrid: attach E-Study note onto P3 (caj_only_no_pdf) and run review-prep
    const noteHybrid = path.join(tmpRoot, "hybrid_note.md");
    fs.writeFileSync(noteHybrid, "## 论文3仅CAJ\n> 通过知网研学完成精读摘录 [p.4]\n- 补充结论 #结论 #研学互补\n", "utf8");
    assert.equal((await runCli(["import-notes", "patha_e2e", "--file", noteHybrid], env)).status, 0);
    const rev = await runCli(["review-prep", "patha_e2e"], env);
    assert.equal(rev.status, 0, rev.stderr);
    const revObj = JSON.parse(rev.stdout);
    assert.equal(revObj.withNotesCount, 1);
    assert.equal(revObj.withExtractedCount, 2); // P1 & P6 have non-OCR extracted PDFs
    assert.equal(revObj.ocrNeededCount, 1); // P2 flagged for OCR
    assert.ok(fs.existsSync(revObj.thematicClustersPath));
    assert.ok(fs.existsSync(revObj.reviewOutlinePath));
  } finally {
    await mock.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Scenario C: Python merge CLI and portable skill CLI resolution", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-e2e-misc-"));
  try {
    // 1. python -m cnki_tools merge (mixed dict + top-level array JSON)
    const f1 = path.join(tmpRoot, "m1.json");
    const f2 = path.join(tmpRoot, "m2.json");
    const out = path.join(tmpRoot, "merged.json");
    fs.writeFileSync(f1, JSON.stringify({ requestedKeywords: ["词A"], entries: [{ cnki_id: "CJFD:M1", title: "合并论文", matchedByKeywords: ["词A"] }] }), "utf8");
    fs.writeFileSync(f2, JSON.stringify([{ cnki_id: "CJFD:M1", title: "合并论文", abstract: "补全摘要", matchedByKeywords: ["词B"] }, { title: "第二篇", date: "2024" }]), "utf8");

    const mRes = await execAsync(
      "python3",
      ["-m", "cnki_tools", "merge", "--inputs", f1, f2, "--output", out],
      { env: { ...process.env, PYTHONPATH: PYTHON_DIR } },
    );
    assert.equal(mRes.status, 0, mRes.stderr);
    const merged = JSON.parse(fs.readFileSync(out, "utf8"));
    assert.equal(merged.entries.length, 2);
    assert.deepEqual(merged.entries[0].matchedByKeywords, ["词A", "词B"]);
    assert.equal(merged.entries[0].abstract, "补全摘要");

    // 2. Skill CLI resolution with CNKI_RESEARCH_HOME and relative fallback from skill/
    const envWithHome = { ...process.env, CNKI_RESEARCH_HOME: REPO_ROOT, CNKI_PROJECTS_DIR: path.join(tmpRoot, "p1") };
    const s1 = await execAsync("bash", ["-c", 'CLI="$CNKI_RESEARCH_HOME/bin/cnki-research.js"; node "$CLI" doctor --json'], { env: envWithHome });
    assert.equal(s1.status, 0, s1.stderr);
    assert.equal(JSON.parse(s1.stdout).ok, true);

    const envRel = { ...process.env, CNKI_PROJECTS_DIR: path.join(tmpRoot, "p2") };
    delete envRel.CNKI_RESEARCH_HOME;
    const s2 = await execAsync(
      "bash",
      ["-c", `CNKI_HOME="\${CNKI_RESEARCH_HOME:-$(cd "${path.join(REPO_ROOT, "skill")}/.." && pwd)}"; node "$CNKI_HOME/bin/cnki-research.js" doctor --json`],
      { env: envRel },
    );
    assert.equal(s2.status, 0, s2.stderr);
    assert.equal(JSON.parse(s2.stdout).ok, true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Scenario D: Passive human-completion detection auto-minimizes and resumes after captcha and login", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-e2e-autowait-"));
  const validPdfA = makePdfBuffer(["Auto resumed paper A content after manual captcha clear."]);
  const validPdfB = makePdfBuffer(["Paper B downloaded silently after automatic background resume."]);

  let stagingDirFromCdp = null;
  let currentUrl = "";
  let captchaActive = true;
  let loginActive = true;
  let dlSeq = 0;
  const windowStates = [];

  const mock = new MockCdpServer(({ method, params, server }) => {
    if (method === "Browser.setDownloadBehavior") {
      stagingDirFromCdp = params.downloadPath;
      return {};
    }
    if (method === "Browser.getWindowForTarget") return { windowId: 202 };
    if (method === "Browser.setWindowBounds") {
      windowStates.push(params.bounds && params.bounds.windowState);
      // Simulate human completing captcha/login shortly after Chrome pops up (normal)
      if (params.bounds && params.bounds.windowState === "normal") {
        if (currentUrl.includes("/detail/p1") && captchaActive) {
          setTimeout(() => {
            captchaActive = false;
            server.sendEvent("/devtools/page/1", "Page.frameNavigated", {
              frame: { id: "main", url: "https://bar.cnki.net/bar/verify/verifySuccess.html" },
            });
          }, 120);
        } else if (loginActive && currentUrl.includes(encodeURIComponent("auto_kw"))) {
          setTimeout(() => {
            loginActive = false;
          }, 120);
        }
      }
      return {};
    }
    if (method === "Target.activateTarget" || method === "Target.setDiscoverTargets" || method === "Page.bringToFront") {
      return {};
    }
    if (method === "Page.enable" || method === "Runtime.enable") return {};
    if (method === "Page.navigate") {
      currentUrl = params.url || "";
      server.pageUrl = currentUrl;
      return {};
    }
    if (method === "Runtime.evaluate") {
      const expr = params.expression || "";
      // Passive clear-check probe
      if (expr.includes("isVerifySuccess")) {
        return {
          result: {
            value: {
              href: currentUrl,
              isVerifySuccess: false,
              hasVerify: captchaActive && currentUrl.includes("/detail/p1"),
              needsLogin: loginActive && currentUrl.includes(encodeURIComponent("auto_kw")),
              isLoggedIn: !loginActive,
            },
          },
        };
      }
      if (expr.includes("nextBtn.click()")) return { result: { value: false } };
      if (expr.includes("pdfEl.click()")) {
        if (currentUrl.includes("/detail/p1") && captchaActive) {
          setTimeout(() => {
            server.sendEvent("/devtools/page/1", "Page.frameNavigated", {
              frame: { id: "main", url: "https://bar.cnki.net/bar/verify/index.html?token=test" },
            });
          }, 25);
          return { result: { value: { ok: true, href: "https://bar.cnki.net/bar/download/order?id=1", text: "PDF下载", sameTab: true } } };
        }
        dlSeq += 1;
        const fname = currentUrl.includes("/detail/p1") ? "auto_p1.pdf" : "auto_p2.pdf";
        const bytes = currentUrl.includes("/detail/p1") ? validPdfA : validPdfB;
        fs.writeFileSync(path.join(stagingDirFromCdp, fname), bytes);
        setTimeout(() => {
          server.sendEvent("/devtools/browser", "Browser.downloadWillBegin", { guid: `ag${dlSeq}`, suggestedFilename: fname });
          server.sendEvent("/devtools/browser", "Browser.downloadProgress", { guid: `ag${dlSeq}`, state: "completed" });
        }, 25);
        return { result: { value: { ok: true, href: `${currentUrl}/pdf`, text: "PDF下载", sameTab: true } } };
      }
      if (currentUrl.includes("/detail/")) {
        const isP1 = currentUrl.includes("/detail/p1");
        return {
          result: {
            value: {
              href: currentUrl,
              title: isP1 ? "自动续跑论文A" : "自动续跑论文B",
              hasVerify: false,
              needsLogin: false,
              accessDenied: false,
              authors: ["作者甲"],
              journal: "装饰",
              pdfDownload: { href: `${currentUrl}/pdf`, text: "PDF下载" },
              cajDownload: null,
            },
          },
        };
      }
      if (currentUrl.includes(encodeURIComponent("auto_kw"))) {
        if (loginActive) {
          return { result: { value: { href: "https://login.cnki.net/", hasVerify: false, needsLogin: true, noData: false, hasNextPage: false, rows: [] } } };
        }
        return {
          result: {
            value: {
              href: currentUrl,
              hasVerify: false,
              needsLogin: false,
              noData: false,
              hasNextPage: false,
              rows: [{ title: "自动续跑采集文献", author: "作者甲", journal: "装饰", date: "2026-01-01", dataType: "期刊", database: "CJFQ", filename: "AUTO1", detailUrl: "https://kns.cnki.net/detail/p1" }],
            },
          },
        };
      }
    }
    return {};
  });

  const { port } = await mock.start();
  try {
    const tmpProjects = path.join(tmpRoot, "projects");
    const env = { CNKI_PROJECTS_DIR: tmpProjects, CNKI_NO_OS_ACTIVATE: "1", CNKI_MANUAL_WAIT_POLL_MS: "80" };

    const kwFile = path.join(tmpRoot, "kw.txt");
    fs.writeFileSync(kwFile, "auto_kw\n", "utf8");
    assert.equal((await runCli(["init", "autowait_e2e", "--topic", "自动检测续跑", "--keywords-file", kwFile], env)).status, 0);

    // 1. Collect hits login -> pops up Chrome -> detects login clear -> re-minimizes -> completes with exit 0!
    windowStates.length = 0;
    const cRes = await runCli(["collect", "autowait_e2e", "--wait-timeout", "10", "--delay-ms", "1", "--no-notify", "--port", String(port)], env);
    assert.equal(cRes.status, 0, `${cRes.stdout} ${cRes.stderr}`);
    assert.match(cRes.stdout, /"autoResumedCount": 1/);
    assert.deepEqual(windowStates, ["minimized", "normal", "minimized"]);

    // 2. Download hits slider captcha on p1 -> pops up Chrome -> detects verifySuccess -> re-minimizes -> completes p1 & p2 with exit 0!
    const qPath = path.join(tmpRoot, "q2.json");
    fs.writeFileSync(
      qPath,
      JSON.stringify({
        items: [
          { cnki_id: "CJFQ:A1", title: "自动续跑论文A", detailUrl: "https://kns.cnki.net/detail/p1" },
          { cnki_id: "CJFQ:A2", title: "自动续跑论文B", detailUrl: "https://kns.cnki.net/detail/p2" },
        ],
      }),
      "utf8",
    );
    windowStates.length = 0;
    const dRes = await runCli(["download", "autowait_e2e", "--queue", qPath, "--wait-timeout", "10", "--delay-ms", "1", "--no-notify", "--port", String(port)], env);
    assert.equal(dRes.status, 0, `${dRes.stdout} ${dRes.stderr}`);
    assert.match(dRes.stdout, /"autoResumedCount": 1/);
    assert.match(dRes.stdout, /"ok": true/);
    assert.deepEqual(windowStates, ["minimized", "normal", "minimized"]);
    const manifest = JSON.parse(fs.readFileSync(path.join(tmpProjects, "autowait_e2e", "manifest.json"), "utf8"));
    assert.equal(manifest.items["CJFQ:A1"].status, "ok");
    assert.equal(manifest.items["CJFQ:A2"].status, "ok");
  } finally {
    await mock.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
