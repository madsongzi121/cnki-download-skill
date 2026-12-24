"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { EXIT_CODES, loadConfig, runDoctor } = require("./config");
const { ProjectStore, cleanText } = require("./storage/project-store");
const { PythonBridge } = require("./bridges/python-bridge");
const { openBrowser, attachToBrowser, minimizeBrowserWindow, revealBrowserWindow, waitForManualCompletion, sleep } = require("./cdp/browser");
const { getManualClearCheckExpression } = require("./cnki/selectors");
const { collectCatalog } = require("./cnki/collector");
const { downloadPapers } = require("./cnki/downloader");
const { sendPauseNotification } = require("./notify");

function parsePositiveInt(flagName, raw) {
  const str = String(raw ?? "").trim();
  if (!/^\d+$/.test(str)) {
    throw new UsageError(`Option ${flagName} requires a positive integer, got "${raw}".`);
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new UsageError(`Option ${flagName} requires a positive integer, got "${raw}".`);
  }
  return num;
}

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.exitCode = EXIT_CODES.USAGE;
  }
}

function parseFlags(argv) {
  const positionals = [];
  const flags = { _: positionals, group: [], files: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const eqIdx = token.indexOf("=");
    let key;
    let val;
    if (eqIdx >= 0) {
      key = token.slice(2, eqIdx);
      val = token.slice(eqIdx + 1);
    } else {
      key = token.slice(2);
      if (
        ["resume", "dry-run", "core-only", "force", "json", "help", "no-notify", "exact-journal", "visible", "background", "wait-manual", "no-wait-manual"].includes(key)
      ) {
        val = true;
      } else {
        if (i + 1 >= argv.length) {
          throw new UsageError(`Missing value for option --${key}.`);
        }
        val = argv[i + 1];
        i += 1;
      }
    }
    if (key === "group") {
      flags.group.push(val);
    } else if (key === "file") {
      flags.files.push(val);
      flags.file = val;
    } else {
      flags[key] = val;
    }
  }
  return flags;
}

function readLinesFile(filePath) {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`File not found: ${resolved}`);
  }
  return fs
    .readFileSync(resolved, "utf8")
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

function printHelp() {
  console.log(`cnki-research - 合规知网文献调研、PDF归档与综述准备 CLI

用法:
  cnki-research doctor [--json]
  cnki-research open-browser [--port 9222] [--url https://www.cnki.net/]
  cnki-research init <project-id> --topic "选题" [--keywords-file <path>] [--group "词1,词2" ...]
  cnki-research collect <project-id> [--keywords-file <path> | --journal "期刊名" [--exact-journal]] [--field SU|LY|TI|AU|KY] [--sort date|relevance|cited|downloads] [--top-n 50] [--max-pages 3] [--delay-ms 2500] [--visible] [--no-wait-manual] [--wait-timeout 300] [--resume] [--no-notify] [--port 9222]
  cnki-research import <project-id> --file <path> [--format auto|refworks|ris|noteexpress|endnote|csv|xlsx|json]
  cnki-research import-notes <project-id> --file <docx|xlsx|md|txt|html|json> [--file <path2> ...]
  cnki-research rank <project-id> [--journals-file <path>] [--core-only] [--limit N] [--min-year YYYY]
  cnki-research audit <project-id> [--journals-file <path>] [--json]
  cnki-research download <project-id> [--queue <path> | --titles-file <path>] [--dry-run] [--visible] [--no-wait-manual] [--wait-timeout 300] [--resume] [--no-notify] [--limit N] [--delay-ms 2500] [--port 9222]
  cnki-research extract <project-id> [--force]
  cnki-research review-prep <project-id>
  cnki-research status <project-id> [--json]

窗口与验证续跑行为:
  默认在后台静默最小化运行内置隔离 Chrome（不跳弹窗、不抢焦点）；
  仅在 open-browser 首次登录、登录过期（退出码 4）或触发滑块验证（退出码 3）时自动弹窗并聚焦至对应标签页；
  默认开启被动检测（--wait-manual，最长等待 300s）：你手动通过滑块/登录后，CLI 会自动检测到通过状态、自动把 Chrome 退回后台最小化并无感继续剩余任务（加 --no-wait-manual 可改为立即保存断点退出）。
  如需全程观察浏览器操作，可附加 --visible。

退出码:
  0  成功
  1  运行错误
  2  参数错误
  3  遇到人机验证/滑块（已保存断点，请在 Chrome 手动完成后加 --resume 续跑）
  4  需要登录或登录过期（已保存断点，请在 Chrome 手动登录后加 --resume 续跑）
`);
}

function requireProjectId(flags) {
  const id = flags._[1];
  if (!id) throw new UsageError("Missing required <project-id> argument.");
  return id;
}

async function runCli(argv) {
  if (!argv.length || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    printHelp();
    return EXIT_CODES.OK;
  }

  const command = argv[0];
  const flags = parseFlags(argv);
  if (flags.help) {
    printHelp();
    return EXIT_CODES.OK;
  }

  const overrides = {};
  if (flags.config) overrides.configPath = flags.config;
  if (flags.port !== undefined) overrides.remoteDebuggingPort = parsePositiveInt("--port", flags.port);
  if (flags["delay-ms"] !== undefined) overrides.requestDelayMs = parsePositiveInt("--delay-ms", flags["delay-ms"]);
  if (flags["wait-timeout"] !== undefined) overrides.manualWaitTimeoutSeconds = parsePositiveInt("--wait-timeout", flags["wait-timeout"]);

  const config = loadConfig(overrides);
  const bridge = new PythonBridge(config);

  if (command === "doctor") {
    const diag = await runDoctor(config);
    if (flags.json) {
      console.log(JSON.stringify(diag, null, 2));
    } else {
      console.log(`CNKI Research Suite Doctor (${diag.ok ? "OK" : "ISSUES FOUND"})`);
      for (const c of diag.checks) {
        const badge = c.ok ? "PASS" : (c.optional ? "WARN" : "FAIL");
        console.log(`  [${badge}] ${c.name}: ${c.detail}`);
      }
    }
    return diag.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  }

  if (command === "open-browser") {
    const res = await openBrowser(config, flags.url || "https://www.cnki.net/", {
      background: false,
      revealIfRunning: true,
      navigateIfRunning: Boolean(flags.url),
    });
    console.log(JSON.stringify(res, null, 2));
    console.log("请在打开的 Chrome 窗口内使用你的机构账号登录知网；之后可运行 collect 或 download（默认后台静默运行，仅需登录或滑块时自动弹窗）。");
    return EXIT_CODES.OK;
  }

  if (command === "init") {
    const projectId = requireProjectId(flags);
    const topic = cleanText(flags.topic || "");
    const keywords = flags["keywords-file"] ? readLinesFile(flags["keywords-file"]) : [];
    const topicGroups = (flags.group || [])
      .map((g) => String(g).replace(/[；;]/g, ",").split(",").map((x) => x.trim()).filter(Boolean))
      .filter((g) => g.length > 0);
    const store = new ProjectStore(config.projectsDir, projectId);
    const project = await store.initProject({ topic, keywords, topicGroups });
    console.log(JSON.stringify({ ok: true, rootDir: store.rootDir, project }, null, 2));
    return EXIT_CODES.OK;
  }

  if (command === "collect") {
    const projectId = requireProjectId(flags);
    const topN = flags["top-n"] !== undefined ? parsePositiveInt("--top-n", flags["top-n"]) : 50;
    const maxPages = flags["max-pages"] !== undefined ? parsePositiveInt("--max-pages", flags["max-pages"]) : 3;
    const allowedFields = new Set(["SU", "LY", "TI", "AU", "KY", "AB", "FU"]);
    let field = flags.field ? String(flags.field).toUpperCase() : (flags.journal ? "LY" : "SU");
    if (!allowedFields.has(field)) {
      throw new UsageError(`Option --field must be one of ${[...allowedFields].join("|")}, got "${flags.field}".`);
    }
    const allowedSorts = new Set(["date", "relevance", "cited", "downloads", "composite"]);
    const sortBy = flags.sort ? String(flags.sort).toLowerCase() : (flags.journal ? "date" : null);
    if (sortBy && !allowedSorts.has(sortBy)) {
      throw new UsageError(`Option --sort must be one of ${[...allowedSorts].join("|")}, got "${flags.sort}".`);
    }
    const store = new ProjectStore(config.projectsDir, projectId);
    const project = await store.loadProject();
    let keywords = [];
    if (flags.journal) {
      keywords = [cleanText(flags.journal)];
    } else if (flags["keywords-file"]) {
      keywords = readLinesFile(flags["keywords-file"]);
    } else {
      keywords = project.keywords || [];
    }
    const exactJournal = flags["exact-journal"] ? cleanText(flags.journal || keywords[0] || "") : "";
    if (!keywords.length && !flags.resume) {
      throw new UsageError("No keywords found. Pass --keywords-file <path>, --journal <name>, or initialize project with keywords.");
    }

    const background = flags.visible ? false : (flags.background ? true : Boolean(config.backgroundMode));
    const autoWaitEnabled = flags["no-wait-manual"] ? false : (flags["wait-manual"] ? true : Boolean(config.autoWaitOnPause));
    const maxAutoResumes = Math.max(1, Number(config.maxAutoResumesPerRun) || 10);
    const { browserSession, pageSession, pageTarget } = await attachToBrowser(config, store.paths.stagingDir, {
      background,
      autoLaunch: config.autoLaunchBrowser !== false,
    });
    const notifyEnabled = Boolean(config.notifyOnPause) && !flags["no-notify"];
    try {
      let effectiveResume = Boolean(flags.resume);
      let autoResumedCount = 0;
      let outcome = null;

      while (true) {
        outcome = await collectCatalog({
          session: pageSession,
          store,
          config,
          keywords,
          topN,
          maxPages,
          field,
          sortBy,
          exactJournal,
          resume: effectiveResume,
        });

        const isPause = outcome.exitCode === EXIT_CODES.CAPTCHA_REQUIRED || outcome.exitCode === EXIT_CODES.LOGIN_REQUIRED;
        if (!isPause) break;

        const isCaptcha = outcome.exitCode === EXIT_CODES.CAPTCHA_REQUIRED;
        const reveal = await revealBrowserWindow(browserSession, {
          targetId: pageTarget.id,
          pageSession,
          port: config.remoteDebuggingPort,
        });
        outcome.windowRevealed = Boolean(reveal.ok);
        await sendPauseNotification({
          enabled: notifyEnabled,
          title: isCaptcha ? "CNKI 采集已暂停：需要安全验证" : "CNKI 采集已暂停：需要登录",
          message: autoWaitEnabled
            ? `项目 ${projectId} 已自动弹出 Chrome，请你手动完成${isCaptcha ? "滑块验证" : "登录"}，通过后将自动退回后台继续采集。`
            : `项目 ${projectId} 已自动弹出 Chrome，请在完成后加 --resume 续跑。`,
        });

        if (!autoWaitEnabled || autoResumedCount >= maxAutoResumes) {
          break;
        }

        const waitRes = await waitForManualCompletion({
          browserSession,
          pageSession,
          pageTargetId: pageTarget.id,
          pauseTargetId: pageTarget.id,
          reason: isCaptcha ? "captcha" : "login",
          port: config.remoteDebuggingPort,
          timeoutMs: (config.manualWaitTimeoutSeconds || 300) * 1000,
          pollMs: config.manualWaitPollMs || 1200,
          checkExpression: getManualClearCheckExpression(),
        });
        if (!waitRes.cleared) {
          outcome.waitTimedOut = true;
          break;
        }

        autoResumedCount += 1;
        console.log(`  -> 检测到人工${isCaptcha ? "验证" : "登录"}已通过（${waitRes.signal}，耗时 ${(waitRes.elapsedMs / 1000).toFixed(1)}s），自动继续采集（第 ${autoResumedCount} 次自动续跑）...`);
        await sleep(Math.min(1500, Math.max(200, config.requestDelayMs || 1000)));
        if (background) {
          await minimizeBrowserWindow(browserSession, pageTarget.id);
        }
        effectiveResume = true;
      }

      outcome.autoResumedCount = autoResumedCount;
      console.log(JSON.stringify(outcome, null, 2));
      return outcome.exitCode;
    } finally {
      await pageSession.close();
      await browserSession.close();
    }
  }

  if (command === "import") {
    const projectId = requireProjectId(flags);
    if (!flags.file) throw new UsageError("Missing required --file <path> for import.");
    const store = new ProjectStore(config.projectsDir, projectId);
    await store.loadProject();
    const args = [
      "import-citations",
      "--file", path.resolve(flags.file),
      "--format", flags.format || "auto",
      "--output", store.paths.catalog,
    ];
    if (fs.existsSync(store.paths.catalog)) {
      args.push("--existing", store.paths.catalog);
    }
    const res = await bridge.run(args, { expectJson: true });
    console.log(JSON.stringify(res.data, null, 2));
    return EXIT_CODES.OK;
  }

  if (command === "import-notes") {
    const projectId = requireProjectId(flags);
    if (!flags.files.length) throw new UsageError("Missing required --file <path> for import-notes.");
    const store = new ProjectStore(config.projectsDir, projectId);
    await store.loadProject();
    const args = [
      "import-notes",
      "--files", ...flags.files.map((p) => path.resolve(p)),
      "--catalog", store.paths.catalog,
      "--manifest", store.paths.manifest,
      "--output", store.paths.notes,
    ];
    if (fs.existsSync(store.paths.notes)) {
      args.push("--existing", store.paths.notes);
    }
    const res = await bridge.run(args, { expectJson: true });
    console.log(JSON.stringify(res.data, null, 2));
    return EXIT_CODES.OK;
  }

  if (command === "rank") {
    const projectId = requireProjectId(flags);
    const minYear = flags["min-year"] !== undefined ? parsePositiveInt("--min-year", flags["min-year"]) : undefined;
    const limit = flags.limit !== undefined ? parsePositiveInt("--limit", flags.limit) : undefined;
    const store = new ProjectStore(config.projectsDir, projectId);
    const project = await store.loadProject();
    const args = [
      "rank",
      "--catalog", store.paths.catalog,
      "--out-dir", store.paths.rankedDir,
      "--queue-out", store.paths.queue,
      "--default-journals", config.defaultJournalsPath,
      "--topic-file", store.paths.project,
      "--title", project.topic ? `${project.topic} — 论文清单` : "论文清单",
    ];
    if (flags["journals-file"]) args.push("--journals-file", path.resolve(flags["journals-file"]));
    if (flags["core-only"]) args.push("--core-only");
    if (minYear !== undefined) args.push("--min-year", String(minYear));
    if (limit !== undefined) args.push("--limit", String(limit));
    for (const g of flags.group || []) args.push("--group", g);
    const res = await bridge.run(args, { expectJson: true });
    console.log(JSON.stringify(res.data, null, 2));
    return EXIT_CODES.OK;
  }

  if (command === "audit") {
    const projectId = requireProjectId(flags);
    const store = new ProjectStore(config.projectsDir, projectId);
    await store.loadProject();
    const args = [
      "audit",
      "--catalog", store.paths.catalog,
      "--default-journals", config.defaultJournalsPath,
      "--topic-file", store.paths.project,
      "--out-md", path.join(store.paths.reportsDir, "audit_report.md"),
      "--out-json", path.join(store.paths.reportsDir, "audit_report.json"),
    ];
    if (flags["journals-file"]) args.push("--journals-file", path.resolve(flags["journals-file"]));
    for (const g of flags.group || []) args.push("--group", g);
    if (flags.json) {
      args.push("--json");
      const res = await bridge.run(args, { expectJson: true });
      console.log(JSON.stringify(res.data, null, 2));
    } else {
      const res = await bridge.run(args, { expectJson: false });
      console.log(res.text);
    }
    return EXIT_CODES.OK;
  }

  if (command === "download") {
    const projectId = requireProjectId(flags);
    const limit = flags.limit !== undefined ? parsePositiveInt("--limit", flags.limit) : undefined;
    const store = new ProjectStore(config.projectsDir, projectId);
    await store.loadProject();

    let queueItems;
    if (flags["titles-file"]) {
      const titles = readLinesFile(flags["titles-file"]);
      queueItems = titles.map((t, idx) => ({ rank: idx + 1, cnki_id: null, title: t, detailUrl: "" }));
    } else {
      queueItems = await store.loadQueue(flags.queue);
    }
    if (limit !== undefined) {
      queueItems = queueItems.slice(0, limit);
    }

    const background = flags.visible ? false : (flags.background ? true : Boolean(config.backgroundMode));
    const autoWaitEnabled = flags["no-wait-manual"] ? false : (flags["wait-manual"] ? true : Boolean(config.autoWaitOnPause));
    const maxAutoResumes = Math.max(1, Number(config.maxAutoResumesPerRun) || 10);
    const { browserSession, pageSession, pageTarget } = await attachToBrowser(config, store.paths.stagingDir, {
      background,
      autoLaunch: config.autoLaunchBrowser !== false,
    });
    const notifyEnabled = Boolean(config.notifyOnPause) && !flags["no-notify"];
    try {
      let effectiveResume = Boolean(flags.resume);
      let autoResumedCount = 0;
      let totalProcessed = 0;
      let windowRevealed = false;
      let waitTimedOut = false;
      let outcome = null;

      while (true) {
        outcome = await downloadPapers({
          browserSession,
          pageSession,
          pageTargetId: pageTarget.id,
          store,
          pythonBridge: bridge,
          config,
          queueItems,
          dryRun: Boolean(flags["dry-run"]),
          resume: effectiveResume,
        });
        totalProcessed += (outcome.results || []).length;

        const isPause = outcome.exitCode === EXIT_CODES.CAPTCHA_REQUIRED || outcome.exitCode === EXIT_CODES.LOGIN_REQUIRED;
        if (!isPause) break;

        const isCaptcha = outcome.exitCode === EXIT_CODES.CAPTCHA_REQUIRED;
        const targetToFocus = (isCaptcha ? outcome.verifyTargetId : outcome.loginTargetId) || pageTarget.id;
        const reveal = await revealBrowserWindow(browserSession, {
          targetId: targetToFocus,
          pageSession: targetToFocus === pageTarget.id ? pageSession : null,
          port: config.remoteDebuggingPort,
        });
        windowRevealed = windowRevealed || Boolean(reveal.ok);
        await sendPauseNotification({
          enabled: notifyEnabled,
          title: isCaptcha ? "CNKI 下载已暂停：需要安全验证" : "CNKI 下载已暂停：需要登录",
          message: autoWaitEnabled
            ? `项目 ${projectId} 已自动弹出 Chrome，请你手动完成${isCaptcha ? "滑块验证" : "登录"}，通过后将自动退回后台继续下载。`
            : `项目 ${projectId} 已保存断点并自动弹出 Chrome，请在完成后加 --resume 续跑。`,
        });

        if (!autoWaitEnabled || autoResumedCount >= maxAutoResumes) {
          break;
        }

        const waitRes = await waitForManualCompletion({
          browserSession,
          pageSession,
          pageTargetId: pageTarget.id,
          pauseTargetId: targetToFocus,
          reason: isCaptcha ? "captcha" : "login",
          port: config.remoteDebuggingPort,
          timeoutMs: (config.manualWaitTimeoutSeconds || 300) * 1000,
          pollMs: config.manualWaitPollMs || 1200,
          checkExpression: getManualClearCheckExpression(),
        });
        if (!waitRes.cleared) {
          waitTimedOut = true;
          break;
        }

        autoResumedCount += 1;
        console.log(`  -> 检测到人工${isCaptcha ? "验证" : "登录"}已通过（${waitRes.signal}，耗时 ${(waitRes.elapsedMs / 1000).toFixed(1)}s），自动退回后台并继续下载（第 ${autoResumedCount} 次自动续跑）...`);
        await sleep(Math.min(1500, Math.max(200, config.requestDelayMs || 1000)));
        if (background) {
          await minimizeBrowserWindow(browserSession, pageTarget.id);
        }
        effectiveResume = true;
      }

      console.log(JSON.stringify({
        ok: outcome.ok,
        stoppedReason: outcome.stoppedReason,
        windowRevealed,
        background,
        autoResumedCount,
        waitTimedOut,
        reportPath: outcome.reportPath,
        processed: totalProcessed,
      }, null, 2));
      return outcome.exitCode;
    } finally {
      await pageSession.close();
      await browserSession.close();
    }
  }

  if (command === "extract") {
    const projectId = requireProjectId(flags);
    const store = new ProjectStore(config.projectsDir, projectId);
    await store.loadProject();
    const manifest = await store.loadManifest();
    const entries = Object.entries(manifest.items || {});
    const summary = { ok: true, extracted: 0, skipped: 0, needsOcr: 0, failed: 0, items: [] };

    for (const [key, item] of entries) {
      const pdfPath = item.pdfPath;
      if (!pdfPath || !fs.existsSync(pdfPath)) continue;
      const res = await bridge.extractPdf(pdfPath, store.paths.extractedDir, item, { force: Boolean(flags.force) });
      if (res.ok) {
        if (res.skipped) summary.skipped += 1;
        else summary.extracted += 1;
        if (res.needs_ocr) summary.needsOcr += 1;
        await store.upsertManifestItem(key, {
          extractedMdPath: res.markdown_path,
          extractedPagesJsonPath: res.pages_json_path,
          pageCount: res.page_count,
          needsOcr: Boolean(res.needs_ocr),
          totalChars: res.total_chars,
        });
      } else {
        summary.failed += 1;
        summary.ok = false;
      }
      summary.items.push({ key, ok: res.ok, skipped: Boolean(res.skipped), needsOcr: Boolean(res.needs_ocr), error: res.error || null });
    }
    console.log(JSON.stringify(summary, null, 2));
    return summary.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
  }

  if (command === "review-prep") {
    const projectId = requireProjectId(flags);
    const store = new ProjectStore(config.projectsDir, projectId);
    const project = await store.loadProject();
    const args = [
      "review-prep",
      "--manifest", store.paths.manifest,
      "--catalog", store.paths.catalog,
      "--out-dir", store.paths.reviewDir,
      "--topic", project.topic || "",
    ];
    if (fs.existsSync(store.paths.notes)) {
      args.push("--notes", store.paths.notes);
    }
    const res = await bridge.run(args, { expectJson: true });
    console.log(JSON.stringify(res.data, null, 2));
    return EXIT_CODES.OK;
  }

  if (command === "status") {
    const projectId = requireProjectId(flags);
    const store = new ProjectStore(config.projectsDir, projectId);
    const status = await store.getStatus();
    if (flags.json) {
      console.log(JSON.stringify(status, null, 2));
    } else {
      console.log(`项目: ${status.projectId} (${status.topic || "未填写选题"})`);
      console.log(`目录: ${status.rootDir}`);
      console.log(`清单总数: ${status.catalogCount} | manifest 条目: ${status.manifestCount}`);
      console.log(`已验证 PDF: ${status.pdfCount} | 已提取正文: ${status.extractedCount} | 待 OCR: ${status.needsOcrCount}`);
      console.log(`研学笔记: ${status.notesTotal} 条（已关联 ${status.notesMatched} / 未关联 ${status.notesUnmatched}，覆盖 ${status.papersWithNotes} 篇文献）`);
      console.log(`状态分布: ${JSON.stringify(status.statusBreakdown)}`);
      if (status.collectCheckpoint) console.log(`采集断点: ${JSON.stringify(status.collectCheckpoint)}`);
      if (status.downloadCheckpoint) console.log(`下载断点: ${JSON.stringify(status.downloadCheckpoint)}`);
    }
    return EXIT_CODES.OK;
  }

  throw new UsageError(`Unknown command "${command}". Run "cnki-research --help" for usage.`);
}

module.exports = { runCli, parseFlags, parsePositiveInt, UsageError };
