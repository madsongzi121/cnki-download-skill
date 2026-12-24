"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { EXIT_CODES } = require("../config");
const { sleep: defaultSleep } = require("../cdp/browser");
const { cleanText, safeFilenamePart, writeJsonAtomic } = require("../storage/project-store");
const { chooseConfidentRow, extractQueryCandidates, normalizeTitle } = require("./matching");
const {
  getSearchPageStateExpression,
  getDetailPageStateExpression,
  getClickPdfDownloadExpression,
  getDownloadWaitStateExpression,
} = require("./selectors");

const VERIFY_URL_RE = /bar\.cnki\.net\/bar\/verify(?!\/verifySuccess)|verify\.cnki\.net|cnki\.net\/verify\b|\/captcha\b/i;
const LOGIN_URL_RE = /login\.cnki\.net|fsso\.cnki\.net|passport\.cnki\.net/i;

async function evaluateExpr(session, expression) {
  const res = await session.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    userGesture: true,
  });
  return res && res.result ? res.result.value : null;
}

async function waitForDetailReady(session, config, sleepFn) {
  const deadline = Date.now() + (config.waitForResultsMs || 12000);
  const pollMs = Math.max(50, config.pollIntervalMs || 500);
  let last = null;
  while (Date.now() <= deadline) {
    last = await evaluateExpr(session, getDetailPageStateExpression());
    if (
      last &&
      (last.hasVerify || last.needsLogin || last.accessDenied || last.pdfDownload || last.cajDownload || last.title)
    ) {
      return { state: last, timedOut: false };
    }
    if (Date.now() >= deadline) break;
    await sleepFn(pollMs);
  }
  return { state: last || {}, timedOut: true };
}

async function waitForSearchReadyForDownload(session, config, sleepFn) {
  const deadline = Date.now() + (config.waitForResultsMs || 12000);
  const pollMs = Math.max(50, config.pollIntervalMs || 500);
  let last = null;
  while (Date.now() <= deadline) {
    last = await evaluateExpr(session, getSearchPageStateExpression());
    if (last && (last.hasVerify || last.needsLogin || last.noData || (last.rows && last.rows.length > 0))) {
      return { state: last, timedOut: false };
    }
    if (Date.now() >= deadline) break;
    await sleepFn(pollMs);
  }
  return { state: last || { rows: [] }, timedOut: true };
}

async function snapshotDir(dirPath) {
  await fsp.mkdir(dirPath, { recursive: true });
  const entries = await fsp.readdir(dirPath, { withFileTypes: true });
  const map = new Map();
  for (const e of entries) {
    if (!e.isFile() || e.name.endsWith(".crdownload")) continue;
    const st = await fsp.stat(path.join(dirPath, e.name));
    map.set(e.name, { mtimeMs: st.mtimeMs, size: st.size });
  }
  return map;
}

async function waitForStableFile(filePath, pollMs = 300) {
  let prevSize = -1;
  let stableRounds = 0;
  const deadline = Date.now() + Math.max(4000, pollMs * 8);
  while (Date.now() < deadline) {
    const st = await fsp.stat(filePath);
    if (st.size > 0 && st.size === prevSize) {
      stableRounds += 1;
      if (stableRounds >= 2) return true;
    } else {
      stableRounds = 0;
      prevSize = st.size;
    }
    await defaultSleep(pollMs);
  }
  return false;
}

async function moveFileSafely(src, dst) {
  const srcResolved = path.resolve(src);
  const dstResolved = path.resolve(dst);
  if (srcResolved === dstResolved) {
    return dstResolved;
  }
  await fsp.mkdir(path.dirname(dstResolved), { recursive: true });
  try {
    await fsp.rename(srcResolved, dstResolved);
  } catch (err) {
    if (err && err.code === "EXDEV") {
      await fsp.copyFile(srcResolved, dstResolved);
      await fsp.unlink(srcResolved);
    } else {
      throw err;
    }
  }
  return dstResolved;
}

function makeItemKey(item) {
  const cid = cleanText(item.cnki_id || item.id);
  if (cid) return cid;
  return `title::${normalizeTitle(item.title)}`;
}

async function waitForDownloadInStaging({
  browserSession,
  pageSession = null,
  pageTargetId = null,
  stagingDir,
  beforeSnapshot,
  triggerFn,
  timeoutMs,
  pollMs = 400,
  skipStability = false,
}) {
  let activeGuid = null;
  let completed = false;
  let canceled = false;
  let suggestedFilename = null;
  let popupCaptchaUrl = null;
  let popupCaptchaTargetId = null;
  let popupLoginUrl = null;
  let popupLoginTargetId = null;
  let armed = false;

  const inspectTargetInfo = (params) => {
    if (!armed) return;
    const info = params && params.targetInfo ? params.targetInfo : params;
    const url = info && typeof info.url === "string" ? info.url : "";
    const tid = info && typeof info.targetId === "string" ? info.targetId : null;
    if (!url) return;
    if (VERIFY_URL_RE.test(url)) {
      popupCaptchaUrl = url;
      popupCaptchaTargetId = tid;
    } else if (LOGIN_URL_RE.test(url)) {
      popupLoginUrl = url;
      popupLoginTargetId = tid;
    }
  };

  if (browserSession && typeof browserSession.send === "function") {
    try {
      await browserSession.send("Target.setDiscoverTargets", { discover: true });
    } catch {
      // Optional on mock/older sessions
    }
  }

  const offTargetCreated = browserSession && typeof browserSession.on === "function"
    ? browserSession.on("Target.targetCreated", inspectTargetInfo)
    : () => {};
  const offTargetChanged = browserSession && typeof browserSession.on === "function"
    ? browserSession.on("Target.targetInfoChanged", inspectTargetInfo)
    : () => {};

  const offFrameNavigated = pageSession && typeof pageSession.on === "function"
    ? pageSession.on("Page.frameNavigated", (params) => {
      if (!armed) return;
      const frame = params && params.frame;
      if (!frame || frame.parentId) return;
      const url = typeof frame.url === "string" ? frame.url : "";
      if (VERIFY_URL_RE.test(url)) {
        popupCaptchaUrl = url;
        popupCaptchaTargetId = pageTargetId || null;
      } else if (LOGIN_URL_RE.test(url)) {
        popupLoginUrl = url;
        popupLoginTargetId = pageTargetId || null;
      }
    })
    : () => {};

  const offBegin = browserSession && typeof browserSession.on === "function"
    ? browserSession.on("Browser.downloadWillBegin", (params) => {
      if (!activeGuid) {
        activeGuid = params.guid || null;
        suggestedFilename = params.suggestedFilename || null;
      }
    })
    : () => {};

  const offProg = browserSession && typeof browserSession.on === "function"
    ? browserSession.on("Browser.downloadProgress", (params) => {
      if (!activeGuid || params.guid === activeGuid) {
        if (params.state === "completed") completed = true;
        if (params.state === "canceled") canceled = true;
      }
    })
    : () => {};

  try {
    armed = true;
    const clickInfo = await triggerFn();
    if (!clickInfo || !clickInfo.ok) {
      return { ok: false, clickInfo, filePath: null, error: clickInfo ? clickInfo.reason : "click_failed" };
    }

    const deadline = Date.now() + timeoutMs;
    const domCheckIntervalMs = Math.max(800, pollMs * 2);
    let nextDomCheckAt = Date.now() + Math.max(600, pollMs * 2);

    while (Date.now() < deadline) {
      if (popupCaptchaUrl) {
        return {
          ok: false,
          clickInfo,
          filePath: null,
          error: "captcha_popup",
          verifyUrl: popupCaptchaUrl,
          verifyTargetId: popupCaptchaTargetId,
        };
      }
      if (popupLoginUrl) {
        return {
          ok: false,
          clickInfo,
          filePath: null,
          error: "login_popup",
          loginUrl: popupLoginUrl,
          loginTargetId: popupLoginTargetId,
        };
      }
      if (canceled) {
        return { ok: false, clickInfo, filePath: null, error: "download_canceled" };
      }
      if (completed && suggestedFilename) {
        const candidate = path.join(stagingDir, suggestedFilename);
        if (fs.existsSync(candidate)) {
          if (!skipStability) await waitForStableFile(candidate, pollMs);
          return { ok: true, clickInfo, filePath: candidate, method: "cdp_event" };
        }
      }
      // Fallback: inspect isolated stagingDir ONLY (never ~/Downloads)
      const entries = await fsp.readdir(stagingDir, { withFileTypes: true });
      const fresh = [];
      for (const e of entries) {
        if (!e.isFile()) continue;
        if (e.name.endsWith(".crdownload") || e.name.endsWith(".tmp")) continue;
        const full = path.join(stagingDir, e.name);
        const st = await fsp.stat(full);
        const prev = beforeSnapshot.get(e.name);
        if (prev && prev.mtimeMs >= st.mtimeMs && prev.size === st.size) continue;
        fresh.push({ path: full, mtimeMs: st.mtimeMs });
      }
      if (fresh.length > 0) {
        fresh.sort((a, b) => b.mtimeMs - a.mtimeMs);
        const chosenPath = fresh[0].path;
        if (!skipStability) await waitForStableFile(chosenPath, pollMs);
        return { ok: true, clickInfo, filePath: chosenPath, method: completed ? "cdp_event_scan" : "staging_poll" };
      }

      // Periodically inspect current page DOM for in-page login modals or in-page slider overlays
      if (!activeGuid && !completed && pageSession && Date.now() >= nextDomCheckAt) {
        nextDomCheckAt = Date.now() + domCheckIntervalMs;
        try {
          const domGuard = await evaluateExpr(pageSession, getDownloadWaitStateExpression());
          if (domGuard && domGuard.hasVerify) {
            return {
              ok: false,
              clickInfo,
              filePath: null,
              error: "captcha_popup",
              verifyUrl: domGuard.href || "",
              verifyTargetId: pageTargetId || null,
            };
          }
          if (domGuard && domGuard.needsLogin) {
            return {
              ok: false,
              clickInfo,
              filePath: null,
              error: "login_popup",
              loginUrl: domGuard.href || "",
              loginTargetId: pageTargetId || null,
            };
          }
        } catch {
          // Page may be mid-navigation; ignore transient evaluation errors
        }
      }

      await defaultSleep(pollMs);
    }
    return { ok: false, clickInfo, filePath: null, error: "download_timeout" };
  } finally {
    offBegin();
    offProg();
    offTargetCreated();
    offTargetChanged();
    offFrameNavigated();
  }
}

/**
 * Compliant official-PDF downloader:
 * - Prefers direct detailUrl navigation + metadata enrichment
 * - Never falls back to first row on ambiguity
 * - Stops immediately with checkpoint on captcha (exit 3) or login (exit 4)
 * - Isolates downloads to project downloads_staging/ (never ~/Downloads, never deletes originals)
 * - Verifies PDF via Python pypdf before archiving into papers/
 * - Never decrypts KDH/DRM; archives non-PDF files untouched to raw_other/
 */
async function downloadPapers({
  browserSession,
  pageSession,
  pageTargetId = null,
  store,
  pythonBridge,
  config,
  queueItems,
  dryRun = false,
  resume = false,
  sameTabClick = true,
  log = console.log,
  sleepFn = defaultSleep,
  skipStability = false,
}) {
  await store.ensureDirs();
  const items = Array.isArray(queueItems) ? queueItems : [];
  let startIndex = 0;

  if (resume) {
    const cp = await store.loadDownloadCheckpoint();
    if (cp && cp.status !== "completed" && Number.isInteger(cp.nextIndex)) {
      startIndex = Math.max(0, Math.min(cp.nextIndex, items.length));
      log(`Resuming download queue from item ${startIndex + 1}/${items.length}`);
    }
  }

  const results = [];

  for (let i = startIndex; i < items.length; i += 1) {
    const item = items[i];
    const itemKey = makeItemKey(item);
    const label = `[${i + 1}/${items.length}] ${item.cnki_id || "(no-id)"} ${item.title}`;
    log(`\n${label}`);

    // Idempotent skip for already verified PDFs
    const manifest = await store.loadManifest();
    const existing = manifest.items && manifest.items[itemKey];
    if (existing && existing.status === "ok" && existing.pdfPath && fs.existsSync(existing.pdfPath)) {
      log(`  -> skipped_existing: ${existing.pdfPath}`);
      results.push({ itemKey, title: item.title, status: "skipped_existing", pdfPath: existing.pdfPath });
      await store.saveDownloadCheckpoint({ status: "in_progress", nextIndex: i + 1, total: items.length });
      continue;
    }

    // Step 1: resolve detailUrl (prefer direct detailUrl; search strictly if missing)
    let detailUrl = cleanText(item.detailUrl);
    if (!detailUrl) {
      const queries = extractQueryCandidates(item.title);
      let matchResult = null;
      for (const query of queries) {
        const searchUrl = `${config.searchBaseUrl}${encodeURIComponent(query)}`;
        await pageSession.send("Page.navigate", { url: searchUrl });
        const { state } = await waitForSearchReadyForDownload(pageSession, config, sleepFn);
        if (state.hasVerify) {
          await store.saveDownloadCheckpoint({ status: "captcha_required", nextIndex: i, total: items.length });
          await store.upsertManifestItem(itemKey, { ...item, cnki_id: item.cnki_id || null, status: "captcha_required" });
          const reportPath = await _writeReport(store, results, "captcha");
          log("  -> Captcha detected during lookup. Saved checkpoint. Complete it in Chrome, then run with --resume.");
          return { ok: false, stoppedReason: "captcha", exitCode: EXIT_CODES.CAPTCHA_REQUIRED, reportPath, results };
        }
        if (state.needsLogin) {
          await store.saveDownloadCheckpoint({ status: "login_required", nextIndex: i, total: items.length });
          await store.upsertManifestItem(itemKey, { ...item, cnki_id: item.cnki_id || null, status: "login_required" });
          const reportPath = await _writeReport(store, results, "login");
          log("  -> Login required during lookup. Saved checkpoint. Log in via Chrome, then run with --resume.");
          return { ok: false, stoppedReason: "login", exitCode: EXIT_CODES.LOGIN_REQUIRED, reportPath, results };
        }
        if (state.rows && state.rows.length > 0) {
          matchResult = chooseConfidentRow(item, state.rows);
          if (matchResult.matched) {
            detailUrl = cleanText(matchResult.row.detailUrl);
            break;
          }
          if (matchResult.reason === "ambiguous") {
            break;
          }
        }
      }
      if (!detailUrl) {
        const status = matchResult && matchResult.reason === "ambiguous" ? "ambiguous_needs_review" : "not_found";
        const candidates = matchResult ? (matchResult.candidates || []).map((c) => c.title) : [];
        log(`  -> ${status} (never falls back to first result)`);
        await store.upsertManifestItem(itemKey, {
          ...item,
          cnki_id: item.cnki_id || null,
          status,
          candidates,
        });
        results.push({ itemKey, title: item.title, status, candidates });
        await store.saveDownloadCheckpoint({ status: "in_progress", nextIndex: i + 1, total: items.length });
        continue;
      }
    }

    // Step 2: navigate to detail page and inspect state + metadata
    await pageSession.send("Page.navigate", { url: detailUrl });
    const { state: detail } = await waitForDetailReady(pageSession, config, sleepFn);

    if (detail.hasVerify) {
      await store.saveDownloadCheckpoint({ status: "captcha_required", nextIndex: i, total: items.length });
      await store.upsertManifestItem(itemKey, { ...item, detailUrl, status: "captcha_required" });
      const reportPath = await _writeReport(store, results, "captcha");
      log("  -> Captcha detected on detail page. Saved checkpoint. Complete it in Chrome, then run with --resume.");
      return { ok: false, stoppedReason: "captcha", exitCode: EXIT_CODES.CAPTCHA_REQUIRED, reportPath, results };
    }

    if (detail.needsLogin) {
      await store.saveDownloadCheckpoint({ status: "login_required", nextIndex: i, total: items.length });
      await store.upsertManifestItem(itemKey, { ...item, detailUrl, status: "login_required" });
      const reportPath = await _writeReport(store, results, "login");
      log("  -> Login required on detail page. Saved checkpoint. Log in via Chrome, then run with --resume.");
      return { ok: false, stoppedReason: "login", exitCode: EXIT_CODES.LOGIN_REQUIRED, reportPath, results };
    }

    // Verify title match if detail page returned a title
    const targetNorm = normalizeTitle(item.title);
    const detailNorm = normalizeTitle(detail.title);
    if (detailNorm && targetNorm && detailNorm !== targetNorm && !detailNorm.includes(targetNorm) && !targetNorm.includes(detailNorm)) {
      log(`  -> title_mismatch on detail page: got "${detail.title}"`);
      await store.upsertManifestItem(itemKey, {
        ...item,
        detailUrl,
        status: "title_mismatch",
        detailTitle: detail.title,
      });
      results.push({ itemKey, title: item.title, status: "title_mismatch", detailTitle: detail.title });
      await store.saveDownloadCheckpoint({ status: "in_progress", nextIndex: i + 1, total: items.length });
      continue;
    }

    // Enrich metadata from detail page
    const enrichedMeta = {
      ...item,
      detailUrl,
      authors: detail.authors && detail.authors.length ? detail.authors : item.authors || [],
      author: detail.authors && detail.authors.length ? detail.authors.join("; ") : item.author || "",
      institutions: detail.institutions && detail.institutions.length ? detail.institutions : item.institutions || [],
      abstract: cleanText(detail.abstract) || cleanText(item.abstract),
      keywords: detail.keywords && detail.keywords.length ? detail.keywords : item.keywords || [],
      journal: cleanText(detail.journal) || cleanText(item.journal),
      volume: cleanText(detail.volume) || cleanText(item.volume),
      issue: cleanText(detail.issue) || cleanText(item.issue),
      pages: cleanText(detail.pages) || cleanText(item.pages),
      doi: cleanText(detail.doi) || cleanText(item.doi),
      fund: cleanText(detail.fund) || cleanText(item.fund),
    };

    if (detail.accessDenied) {
      log("  -> access_denied (institutional account lacks permission)");
      await store.upsertManifestItem(itemKey, { ...enrichedMeta, status: "access_denied" });
      results.push({ itemKey, title: item.title, status: "access_denied" });
      await store.saveDownloadCheckpoint({ status: "in_progress", nextIndex: i + 1, total: items.length });
      continue;
    }

    if (!detail.pdfDownload) {
      const status = detail.cajDownload ? "caj_only_no_pdf" : "no_pdf_entry";
      log(`  -> ${status} (PDF-only policy; CAJ/DRM is not decrypted)`);
      await store.upsertManifestItem(itemKey, { ...enrichedMeta, status });
      results.push({ itemKey, title: item.title, status });
      if (!dryRun) {
        await store.saveDownloadCheckpoint({ status: "in_progress", nextIndex: i + 1, total: items.length });
      }
      continue;
    }

    if (dryRun) {
      log(`  -> dry_run_pdf_available: ${detail.pdfDownload.href}`);
      await store.upsertManifestItem(itemKey, { ...enrichedMeta, status: "dry_run_pdf_available" });
      results.push({ itemKey, title: item.title, status: "dry_run_pdf_available", pdfUrl: detail.pdfDownload.href });
      continue;
    }

    // Step 3: click official PDF download & capture file in isolated staging dir
    const beforeSnapshot = await snapshotDir(store.paths.stagingDir);
    const dl = await waitForDownloadInStaging({
      browserSession,
      pageSession,
      pageTargetId,
      stagingDir: store.paths.stagingDir,
      beforeSnapshot,
      triggerFn: () => evaluateExpr(pageSession, getClickPdfDownloadExpression({ sameTab: sameTabClick })),
      timeoutMs: Math.max(1000, (config.waitForDownloadSeconds || 60) * 1000),
      pollMs: Math.min(500, config.pollIntervalMs || 400),
      skipStability,
    });

    if (!dl.ok || !dl.filePath) {
      if (dl.error === "captcha_popup") {
        await store.saveDownloadCheckpoint({ status: "captcha_required", nextIndex: i, total: items.length });
        await store.upsertManifestItem(itemKey, {
          ...enrichedMeta,
          status: "captcha_required",
          verifyUrl: dl.verifyUrl,
        });
        const reportPath = await _writeReport(store, results, "captcha");
        log(`  -> Captcha detected (${dl.verifyUrl || "in-page"}). Saved checkpoint. Complete it in Chrome, then run with --resume.`);
        return {
          ok: false,
          stoppedReason: "captcha",
          exitCode: EXIT_CODES.CAPTCHA_REQUIRED,
          verifyUrl: dl.verifyUrl || "",
          verifyTargetId: dl.verifyTargetId || pageTargetId || null,
          reportPath,
          results,
        };
      }
      if (dl.error === "login_popup") {
        await store.saveDownloadCheckpoint({ status: "login_required", nextIndex: i, total: items.length });
        await store.upsertManifestItem(itemKey, {
          ...enrichedMeta,
          status: "login_required",
          loginUrl: dl.loginUrl,
        });
        const reportPath = await _writeReport(store, results, "login");
        log(`  -> Login required (${dl.loginUrl || "in-page"}). Saved checkpoint. Log in via Chrome, then run with --resume.`);
        return {
          ok: false,
          stoppedReason: "login",
          exitCode: EXIT_CODES.LOGIN_REQUIRED,
          loginUrl: dl.loginUrl || "",
          loginTargetId: dl.loginTargetId || pageTargetId || null,
          reportPath,
          results,
        };
      }
      log(`  -> download_failed: ${dl.error}`);
      await store.upsertManifestItem(itemKey, { ...enrichedMeta, status: "download_failed", error: dl.error });
      results.push({ itemKey, title: item.title, status: "download_failed", error: dl.error });
      await store.saveDownloadCheckpoint({ status: "in_progress", nextIndex: i + 1, total: items.length });
      continue;
    }

    const ext = path.extname(dl.filePath).toLowerCase();
    const safeId = safeFilenamePart(item.cnki_id || itemKey, 64);
    const safeTitle = safeFilenamePart(item.title, 60);

    // Non-PDF downloaded unexpectedly -> archive untouched in raw_other/ (never delete, never decrypt)
    if (ext !== ".pdf") {
      const otherDest = path.join(store.paths.rawOtherDir, `${safeId}__${safeTitle}${ext || ".bin"}`);
      await moveFileSafely(dl.filePath, otherDest);
      log(`  -> non_pdf_archived: ${otherDest}`);
      await store.upsertManifestItem(itemKey, { ...enrichedMeta, status: "non_pdf_archived", rawOtherPath: otherDest });
      results.push({ itemKey, title: item.title, status: "non_pdf_archived", rawOtherPath: otherDest });
      await store.saveDownloadCheckpoint({ status: "in_progress", nextIndex: i + 1, total: items.length });
      continue;
    }

    // Step 4: strict PDF verification via Python pypdf
    const verify = await pythonBridge.verifyPdf(dl.filePath);
    if (!verify.valid) {
      const quarantineDest = path.join(store.paths.quarantineDir, `${safeId}__${safeTitle}.pdf`);
      await moveFileSafely(dl.filePath, quarantineDest);
      log(`  -> invalid_pdf quarantined (${verify.error}): ${quarantineDest}`);
      await store.upsertManifestItem(itemKey, {
        ...enrichedMeta,
        status: "invalid_pdf",
        error: verify.error,
        quarantinePath: quarantineDest,
      });
      results.push({ itemKey, title: item.title, status: "invalid_pdf", error: verify.error, quarantinePath: quarantineDest });
      await store.saveDownloadCheckpoint({ status: "in_progress", nextIndex: i + 1, total: items.length });
      continue;
    }

    // Step 4.5: cross-paper SHA-256 duplicate content check (guards against CNKI returning the same PDF for different papers)
    if (verify.sha256) {
      const latestManifest = await store.loadManifest();
      const dupEntry = Object.entries(latestManifest.items || {}).find(
        ([k, v]) => k !== itemKey && v && v.status === "ok" && v.sha256 === verify.sha256,
      );
      if (dupEntry) {
        const dupKey = dupEntry[0];
        const quarantineDest = path.join(store.paths.quarantineDir, `${safeId}__${safeTitle}__dup.pdf`);
        await moveFileSafely(dl.filePath, quarantineDest);
        log(`  -> duplicate_content_suspected (same sha256 as ${dupKey}): ${quarantineDest}`);
        await store.upsertManifestItem(itemKey, {
          ...enrichedMeta,
          status: "duplicate_content_suspected",
          duplicateOf: dupKey,
          sha256: verify.sha256,
          quarantinePath: quarantineDest,
        });
        results.push({
          itemKey,
          title: item.title,
          status: "duplicate_content_suspected",
          duplicateOf: dupKey,
          sha256: verify.sha256,
          quarantinePath: quarantineDest,
        });
        await store.saveDownloadCheckpoint({ status: "in_progress", nextIndex: i + 1, total: items.length });
        continue;
      }
    }

    const finalDest = path.join(store.paths.papersDir, `${safeId}__${safeTitle}.pdf`);
    await moveFileSafely(dl.filePath, finalDest);
    log(`  -> ok (${verify.page_count} pages): ${finalDest}`);
    await store.upsertManifestItem(itemKey, {
      ...enrichedMeta,
      status: "ok",
      pdfPath: finalDest,
      sha256: verify.sha256,
      fileSize: verify.file_size,
      pageCount: verify.page_count,
      downloadMethod: dl.method,
    });
    results.push({
      itemKey,
      title: item.title,
      status: "ok",
      pdfPath: finalDest,
      pageCount: verify.page_count,
      sha256: verify.sha256,
    });
    await store.saveDownloadCheckpoint({ status: "in_progress", nextIndex: i + 1, total: items.length });

    if (i + 1 < items.length && config.requestDelayMs > 0) {
      await sleepFn(config.requestDelayMs);
    }
  }

  if (!dryRun) {
    await store.saveDownloadCheckpoint({ status: "completed", nextIndex: items.length, total: items.length });
  }
  const reportPath = await _writeReport(store, results, null);
  return { ok: true, stoppedReason: null, exitCode: EXIT_CODES.OK, reportPath, results };
}

async function _writeReport(store, results, stoppedReason) {
  const counts = {};
  for (const r of results) {
    counts[r.status] = (counts[r.status] || 0) + 1;
  }
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const reportPath = path.join(store.paths.reportsDir, `download_report_${ts}.json`);
  await writeJsonAtomic(reportPath, {
    generatedAt: new Date().toISOString(),
    stoppedReason,
    summary: { totalProcessed: results.length, counts },
    results,
  });
  return reportPath;
}

module.exports = {
  downloadPapers,
  moveFileSafely,
  makeItemKey,
};
