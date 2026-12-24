"use strict";

const { EXIT_CODES } = require("../config");
const { sleep: defaultSleep } = require("../cdp/browser");
const { mergeCatalogEntries, cleanText } = require("../storage/project-store");
const { getSearchPageStateExpression, getClickNextPageExpression, getEnsureSortExpression } = require("./selectors");

function buildSearchUrl(baseUrl, keyword, field = "SU") {
  const cleanField = String(field || "SU").toUpperCase();
  const withField = /korder=[A-Z]+/i.test(baseUrl)
    ? baseUrl.replace(/korder=[A-Z]+/i, `korder=${cleanField}`)
    : `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}korder=${cleanField}&kw=`;
  return `${withField}${encodeURIComponent(keyword)}`;
}

function normalizeJournalLoose(name) {
  return cleanText(name)
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/[.·。\s]+$/g, "")
    .replace(/\s+/g, "");
}

async function evaluateExpr(session, expression) {
  const res = await session.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    userGesture: true,
  });
  return res && res.result ? res.result.value : null;
}

function firstRowSignature(rows) {
  if (!Array.isArray(rows) || !rows.length || !rows[0]) return "";
  const r = rows[0];
  return `${r.database || ""}:${r.filename || ""}:${r.title || ""}`;
}

async function waitForSearchReady(session, config, sleepFn, { timeoutMs, prevFirstRowKey = "" } = {}) {
  const maxWait = timeoutMs || config.waitForResultsMs || 12000;
  const pollMs = Math.max(50, config.pollIntervalMs || 500);
  const deadline = Date.now() + maxWait;
  let lastState = null;

  while (Date.now() <= deadline) {
    lastState = await evaluateExpr(session, getSearchPageStateExpression());
    if (lastState) {
      if (lastState.hasVerify || lastState.needsLogin || lastState.noData) {
        return { state: lastState, timedOut: false };
      }
      if (lastState.rows && lastState.rows.length > 0) {
        const sig = firstRowSignature(lastState.rows);
        if (!prevFirstRowKey || sig !== prevFirstRowKey) {
          return { state: lastState, timedOut: false };
        }
      }
    }
    if (Date.now() >= deadline) break;
    await sleepFn(pollMs);
  }
  return { state: lastState || { rows: [], hasVerify: false, needsLogin: false, noData: false, hasNextPage: false }, timedOut: true };
}

/**
 * Polite serial keyword catalog collector with immediate captcha/login checkpointing and --resume support.
 */
async function collectCatalog({
  session,
  store,
  config,
  keywords,
  topN = 50,
  maxPages = 3,
  field = "SU",
  sortBy = null,
  exactJournal = "",
  resume = false,
  log = console.log,
  sleepFn = defaultSleep,
}) {
  const cleanKeywords = (keywords || []).map((k) => cleanText(k)).filter(Boolean);
  if (!cleanKeywords.length) {
    throw new Error("No keywords provided for collection.");
  }

  let startKeywordIdx = 0;
  let startPage = 1;
  let runKeywords = cleanKeywords;

  if (resume) {
    const cp = await store.loadCollectCheckpoint();
    if (cp && Array.isArray(cp.keywords) && cp.keywords.length && cp.status !== "completed") {
      runKeywords = cp.keywords;
      startKeywordIdx = Math.max(0, Number(cp.keywordIndex) || 0);
      startPage = Math.max(1, Number(cp.nextPage) || 1);
      topN = Number(cp.topN) || topN;
      maxPages = Number(cp.maxPages) || maxPages;
      field = cp.field || field;
      sortBy = cp.sortBy !== undefined ? cp.sortBy : sortBy;
      exactJournal = cp.exactJournal !== undefined ? cp.exactJournal : exactJournal;
      log(`Resuming collection from keyword #${startKeywordIdx + 1} ("${runKeywords[startKeywordIdx]}") page ${startPage}`);
    }
  }

  const baseUrl = config.searchBaseUrl;
  const exactJournalNorm = exactJournal ? normalizeJournalLoose(exactJournal) : "";
  let totalAdded = 0;

  for (let ki = startKeywordIdx; ki < runKeywords.length; ki += 1) {
    const keyword = runKeywords[ki];
    let page = ki === startKeywordIdx ? startPage : 1;
    let kwCollected = 0;
    let kwAdded = 0;
    let kwRawHits = 0;

    log(`\n[collect ${ki + 1}/${runKeywords.length}] field=${field}${sortBy ? ` sort=${sortBy}` : ""} keyword="${keyword}" (from page ${page})`);

    const searchUrl = buildSearchUrl(baseUrl, keyword, field);
    await session.send("Page.navigate", { url: searchUrl });

    // Apply requested sort order on first page load if needed (e.g. --sort date)
    if (sortBy) {
      const preWait = await waitForSearchReady(session, config, sleepFn);
      if (!preWait.state.hasVerify && !preWait.state.needsLogin && preWait.state.rows && preWait.state.rows.length > 0) {
        const sortRes = await evaluateExpr(session, getEnsureSortExpression(sortBy));
        if (sortRes && sortRes.changed) {
          await sleepFn(Math.max(1500, config.pollIntervalMs * 3));
        }
      }
    }

    // If resuming past page 1, step forward politely to the checkpointed page
    let prevFirstRowKey = "";
    if (page > 1) {
      let current = 1;
      while (current < page) {
        const navWait = await waitForSearchReady(session, config, sleepFn, { prevFirstRowKey });
        if (navWait.state.hasVerify) {
          await store.saveCollectCheckpoint({
            status: "captcha_required",
            keywords: runKeywords,
            keywordIndex: ki,
            nextPage: current,
            topN,
            maxPages,
            field,
            sortBy,
            exactJournal,
          });
          await _markKeywordRun(store, runKeywords, keyword, {
            status: "captcha_required",
            pagesCompleted: current - 1,
            rawHits: kwRawHits,
            collected: kwCollected,
            reason: "安全验证中断（等待人工完成后 --resume）",
          });
          return {
            ok: false,
            stoppedReason: "captcha",
            exitCode: EXIT_CODES.CAPTCHA_REQUIRED,
            keyword,
            page: current,
            addedCount: totalAdded,
          };
        }
        if (navWait.state.needsLogin) {
          await store.saveCollectCheckpoint({
            status: "login_required",
            keywords: runKeywords,
            keywordIndex: ki,
            nextPage: current,
            topN,
            maxPages,
            field,
            sortBy,
            exactJournal,
          });
          await _markKeywordRun(store, runKeywords, keyword, {
            status: "login_required",
            pagesCompleted: current - 1,
            rawHits: kwRawHits,
            collected: kwCollected,
            reason: "需要登录（请在 Chrome 登录后 --resume）",
          });
          return {
            ok: false,
            stoppedReason: "login",
            exitCode: EXIT_CODES.LOGIN_REQUIRED,
            keyword,
            page: current,
            addedCount: totalAdded,
          };
        }
        prevFirstRowKey = firstRowSignature(navWait.state.rows);
        const clicked = await evaluateExpr(session, getClickNextPageExpression());
        if (!clicked) {
          page = current;
          break;
        }
        await sleepFn(config.requestDelayMs);
        current += 1;
      }
    }

    let pagesCompleted = page - 1;
    let kwStatus = "completed";
    let kwReason = "";

    for (; page <= maxPages; page += 1) {
      const { state, timedOut } = await waitForSearchReady(session, config, sleepFn, { prevFirstRowKey });

      if (state.hasVerify) {
        await store.saveCollectCheckpoint({
          status: "captcha_required",
          keywords: runKeywords,
          keywordIndex: ki,
          nextPage: page,
          topN,
          maxPages,
          field,
          sortBy,
          exactJournal,
        });
        await _markKeywordRun(store, runKeywords, keyword, {
          status: "captcha_required",
          pagesCompleted,
          rawHits: kwRawHits,
          collected: kwCollected,
          reason: `第 ${page} 页触发安全验证，已保存断点`,
        });
        log(`Captcha detected on keyword="${keyword}" page=${page}. Saved checkpoint. Complete it manually in Chrome, then run with --resume.`);
        return {
          ok: false,
          stoppedReason: "captcha",
          exitCode: EXIT_CODES.CAPTCHA_REQUIRED,
          keyword,
          page,
          addedCount: totalAdded,
        };
      }

      if (state.needsLogin) {
        await store.saveCollectCheckpoint({
          status: "login_required",
          keywords: runKeywords,
          keywordIndex: ki,
          nextPage: page,
          topN,
          maxPages,
          field,
          sortBy,
          exactJournal,
        });
        await _markKeywordRun(store, runKeywords, keyword, {
          status: "login_required",
          pagesCompleted,
          rawHits: kwRawHits,
          collected: kwCollected,
          reason: `第 ${page} 页需要登录，已保存断点`,
        });
        log(`Login required on keyword="${keyword}" page=${page}. Saved checkpoint. Log in manually in Chrome, then run with --resume.`);
        return {
          ok: false,
          stoppedReason: "login",
          exitCode: EXIT_CODES.LOGIN_REQUIRED,
          keyword,
          page,
          addedCount: totalAdded,
        };
      }

      if (timedOut && (!state.rows || state.rows.length === 0)) {
        kwStatus = "timeout_empty";
        kwReason = `第 ${page} 页加载超时且无结果行`;
        log(`  page ${page}: timeout_empty (not treated as zero-result noData)`);
        break;
      }

      if (state.noData && (!state.rows || state.rows.length === 0)) {
        if (page === 1) {
          kwStatus = "no_data";
          kwReason = "知网明确返回暂无数据";
        }
        log(`  page ${page}: no data`);
        break;
      }

      const rows = state.rows || [];
      const filteredRows = exactJournalNorm
        ? rows.filter((r) => normalizeJournalLoose(r.journal) === exactJournalNorm)
        : rows;
      kwRawHits += filteredRows.length;
      const remaining = Math.max(0, topN - kwCollected);
      const sliced = filteredRows.slice(0, remaining);
      const newEntries = sliced.map((r) => ({
        ...r,
        sourcePageUrl: state.href || searchUrl,
        matchedByKeywords: [keyword],
      }));

      const currentCat = await store.loadCatalog();
      const { catalog: updatedCat, addedCount } = mergeCatalogEntries(currentCat, newEntries, {
        requestedKeywords: runKeywords,
        keywordRun: {
          keyword,
          status: "in_progress",
          pagesCompleted: page,
          rawHits: kwRawHits,
          collected: kwCollected + sliced.length,
          reason: "",
        },
      });
      await store.saveCatalog(updatedCat);

      kwCollected += sliced.length;
      kwAdded += addedCount;
      totalAdded += addedCount;
      pagesCompleted = page;

      await store.saveCollectCheckpoint({
        status: "in_progress",
        keywords: runKeywords,
        keywordIndex: ki,
        nextPage: page + 1,
        topN,
        maxPages,
        field,
        sortBy,
        exactJournal,
      });

      log(`  page ${page}: rows=${rows.length}${exactJournalNorm ? `, exactJournalMatched=${filteredRows.length}` : ""}, taken=${sliced.length}, newlyAdded=${addedCount}, catalogTotal=${updatedCat.entries.length}`);

      if (kwCollected >= topN || page >= maxPages || !state.hasNextPage) {
        break;
      }

      prevFirstRowKey = firstRowSignature(rows);
      await sleepFn(config.requestDelayMs);
      const clicked = await evaluateExpr(session, getClickNextPageExpression());
      if (!clicked) break;
    }

    await _markKeywordRun(store, runKeywords, keyword, {
      status: kwStatus,
      pagesCompleted,
      rawHits: kwRawHits,
      collected: kwCollected,
      added: kwAdded,
      reason: kwReason,
    });

    // Save checkpoint pointing to next keyword before moving on
      await store.saveCollectCheckpoint({
        status: ki + 1 < runKeywords.length ? "in_progress" : "completed",
        keywords: runKeywords,
        keywordIndex: ki + 1,
        nextPage: 1,
        topN,
        maxPages,
        field,
        sortBy,
        exactJournal,
      });

    if (ki + 1 < runKeywords.length && config.requestDelayMs > 0) {
      await sleepFn(config.requestDelayMs);
    }
  }

  const finalCat = await store.loadCatalog();
  return {
    ok: true,
    stoppedReason: null,
    exitCode: EXIT_CODES.OK,
    addedCount: totalAdded,
    totalCatalogCount: (finalCat.entries || []).length,
  };
}

async function _markKeywordRun(store, requestedKeywords, keyword, runPatch) {
  const cat = await store.loadCatalog();
  const { catalog: updated } = mergeCatalogEntries(cat, [], {
    requestedKeywords,
    keywordRun: { keyword, ...runPatch },
  });
  await store.saveCatalog(updated);
}

module.exports = {
  collectCatalog,
  waitForSearchReady,
  buildSearchUrl,
};
