"use strict";

const fsp = require("fs/promises");
const http = require("http");
const { spawn, execFile } = require("child_process");
const { CdpSession } = require("./client");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function execQuiet(cmd, args, timeoutMs = 2500) {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: "utf8", timeout: timeoutMs }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        stdout: (stdout || "").trim(),
        stderr: (stderr || "").trim(),
      });
    });
  });
}

function httpRequestJson(method, url, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 200)}`));
          return;
        }
        try {
          resolve(text ? JSON.parse(text) : {});
        } catch (error) {
          reject(new Error(`Invalid JSON from ${url}: ${error.message}`));
        }
      });
    });
    req.on("timeout", () => req.destroy(new Error(`HTTP timeout: ${url}`)));
    req.on("error", reject);
    req.end();
  });
}

async function isPortReady(port) {
  try {
    await httpRequestJson("GET", `http://127.0.0.1:${port}/json/version`, 2000);
    return true;
  } catch {
    return false;
  }
}

async function findListeningPid(port) {
  if (process.platform !== "darwin" && process.platform !== "linux") return null;
  const res = await execQuiet("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], 2000);
  if (!res.ok || !res.stdout) return null;
  const first = Number(res.stdout.split(/\s+/)[0]);
  return Number.isInteger(first) && first > 0 ? first : null;
}

async function getFrontmostAppPidOnMac() {
  if (process.platform !== "darwin" || process.env.CNKI_NO_OS_ACTIVATE === "1") return null;
  const script = [
    'ObjC.import("AppKit");',
    "const app = $.NSWorkspace.sharedWorkspace.frontmostApplication;",
    "app && !app.isNil() ? String(app.processIdentifier) : '';",
  ].join(" ");
  const res = await execQuiet("osascript", ["-l", "JavaScript", "-e", script], 2000);
  if (!res.ok || !res.stdout) return null;
  const pid = Number(res.stdout.trim());
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

async function activatePidOnMac(pid, { requireChrome = false } = {}) {
  if (process.platform !== "darwin" || process.env.CNKI_NO_OS_ACTIVATE === "1") {
    return { activated: false, reason: "unsupported_or_disabled" };
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    return { activated: false, reason: "invalid_pid" };
  }
  const script = [
    'ObjC.import("AppKit");',
    `const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid});`,
    "if (!app || app.isNil()) { JSON.stringify({ activated: false, reason: 'not_found' }); }",
    "else {",
    "  const name = app.localizedName && !app.localizedName.isNil() ? ObjC.unwrap(app.localizedName) : '';",
    "  const bundleId = app.bundleIdentifier && !app.bundleIdentifier.isNil() ? ObjC.unwrap(app.bundleIdentifier) : '';",
    `  const requireChrome = ${JSON.stringify(Boolean(requireChrome))};`,
    "  if (requireChrome && !/chrome|chromium/i.test(name + ' ' + bundleId)) {",
    "    JSON.stringify({ activated: false, reason: 'not_chrome', name, bundleId });",
    "  } else {",
    "    app.unhide;",
    "    const ok = Boolean(app.activateWithOptions($.NSApplicationActivateIgnoringOtherApps));",
    "    JSON.stringify({ activated: ok, name, bundleId });",
    "  }",
    "}",
  ].join("\n");
  const res = await execQuiet("osascript", ["-l", "JavaScript", "-e", script], 2500);
  if (!res.ok || !res.stdout) {
    return { activated: false, reason: res.stderr || "osascript_failed" };
  }
  try {
    return JSON.parse(res.stdout);
  } catch {
    return { activated: false, reason: "invalid_json" };
  }
}

async function minimizeBrowserWindow(browserSession, targetId) {
  if (!browserSession || typeof browserSession.send !== "function" || !targetId) {
    return { ok: false, reason: "missing_session_or_target" };
  }
  try {
    const win = await browserSession.send("Browser.getWindowForTarget", { targetId });
    if (!win || typeof win.windowId !== "number") {
      return { ok: false, reason: "no_window_id" };
    }
    await browserSession.send("Browser.setWindowBounds", {
      windowId: win.windowId,
      bounds: { windowState: "minimized" },
    });
    return { ok: true, windowId: win.windowId, windowState: "minimized" };
  } catch (error) {
    return { ok: false, reason: error ? error.message : "minimize_failed" };
  }
}

async function revealBrowserWindow(browserSession, { targetId = null, pageSession = null, port = null } = {}) {
  const result = { ok: false, windowId: null, targetId, osActivated: false };
  if (!browserSession || typeof browserSession.send !== "function") {
    return result;
  }

  let effectiveTargetId = targetId;
  if (!effectiveTargetId && port) {
    try {
      const list = await httpRequestJson("GET", `http://127.0.0.1:${port}/json/list`, 2000);
      const page = Array.isArray(list) ? list.find((t) => t && t.type === "page") : null;
      if (page && page.id) effectiveTargetId = page.id;
    } catch {
      // ignore
    }
  }
  result.targetId = effectiveTargetId;

  if (effectiveTargetId) {
    try {
      const win = await browserSession.send("Browser.getWindowForTarget", { targetId: effectiveTargetId });
      if (win && typeof win.windowId === "number") {
        result.windowId = win.windowId;
        await browserSession.send("Browser.setWindowBounds", {
          windowId: win.windowId,
          bounds: { windowState: "normal" },
        });
        result.ok = true;
      }
    } catch {
      // ignore on unsupported/mock sessions
    }

    try {
      await browserSession.send("Target.activateTarget", { targetId: effectiveTargetId });
      result.ok = true;
    } catch {
      // ignore
    }
  }

  if (pageSession && typeof pageSession.send === "function") {
    try {
      await pageSession.send("Page.bringToFront");
      result.ok = true;
    } catch {
      // ignore
    }
  }

  if (port && process.platform === "darwin" && process.env.CNKI_NO_OS_ACTIVATE !== "1") {
    const pid = await findListeningPid(port);
    if (pid) {
      const act = await activatePidOnMac(pid, { requireChrome: true });
      result.osActivated = Boolean(act.activated);
      if (result.osActivated) result.ok = true;
    }
  }

  return result;
}

async function getOrCreateDedicatedTab(port, browserSession = null, { background = false } = {}) {
  const list = await httpRequestJson("GET", `http://127.0.0.1:${port}/json/list`);
  const pages = Array.isArray(list) ? list.filter((p) => p.type === "page") : [];
  const existingKns = pages.find((p) => typeof p.url === "string" && p.url.includes("kns.cnki.net"));
  if (existingKns) return existingKns;
  const existingCnki = pages.find(
    (p) => typeof p.url === "string" && /www\.cnki\.net|about:blank|chrome:\/\/newtab/i.test(p.url),
  );
  if (existingCnki) return existingCnki;

  // When running in background mode, prefer Target.createTarget({ background: true }) so we never steal focus
  if (background && browserSession && typeof browserSession.send === "function") {
    try {
      const created = await browserSession.send("Target.createTarget", {
        url: "about:blank",
        background: true,
      });
      if (created && created.targetId) {
        const refreshed = await httpRequestJson("GET", `http://127.0.0.1:${port}/json/list`);
        const hit = Array.isArray(refreshed) ? refreshed.find((p) => p.id === created.targetId) : null;
        if (hit) return hit;
      }
    } catch {
      // Fall through to /json/new
    }
  }

  const createUrl = `http://127.0.0.1:${port}/json/new?${encodeURIComponent("about:blank")}`;
  let target;
  try {
    target = await httpRequestJson("PUT", createUrl);
  } catch (error) {
    if (!/HTTP 405/.test(error.message)) throw error;
    target = await httpRequestJson("GET", createUrl);
  }
  return Array.isArray(target) ? target[0] : target;
}

async function openBrowser(
  config,
  initialUrl = "https://www.cnki.net/",
  { background = false, revealIfRunning = true, navigateIfRunning = false } = {},
) {
  const port = config.remoteDebuggingPort;
  if (await isPortReady(port)) {
    let revealed = false;
    if (!background && revealIfRunning) {
      try {
        const version = await httpRequestJson("GET", `http://127.0.0.1:${port}/json/version`, 2000);
        if (version && version.webSocketDebuggerUrl) {
          const browserSession = new CdpSession(version.webSocketDebuggerUrl);
          await browserSession.connect();
          try {
            const list = await httpRequestJson("GET", `http://127.0.0.1:${port}/json/list`, 2000);
            const pages = Array.isArray(list) ? list.filter((p) => p.type === "page") : [];
            const target =
              pages.find((p) => typeof p.url === "string" && /cnki\.net/i.test(p.url)) || pages[0] || null;
            if (navigateIfRunning && target && target.webSocketDebuggerUrl && initialUrl) {
              const pageSession = new CdpSession(target.webSocketDebuggerUrl);
              await pageSession.connect();
              try {
                await pageSession.send("Page.navigate", { url: initialUrl });
              } finally {
                await pageSession.close();
              }
            }
            const rev = await revealBrowserWindow(browserSession, {
              targetId: target ? target.id : null,
              port,
            });
            revealed = Boolean(rev.ok);
          } finally {
            await browserSession.close();
          }
        }
      } catch {
        // Best-effort reveal on already-running Chrome
      }
    }
    return { alreadyRunning: true, port, profileDir: config.chromeProfileDir, revealed };
  }

  const prevFrontPid = background ? await getFrontmostAppPidOnMac() : null;

  await fsp.mkdir(config.chromeProfileDir, { recursive: true });
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${config.chromeProfileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    initialUrl,
  ];
  const child = spawn(config.chromeBinary, args, {
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await isPortReady(port)) {
      if (background) {
        try {
          const version = await httpRequestJson("GET", `http://127.0.0.1:${port}/json/version`, 2000);
          const list = await httpRequestJson("GET", `http://127.0.0.1:${port}/json/list`, 2000);
          const page = Array.isArray(list) ? list.find((p) => p.type === "page") : null;
          if (version && version.webSocketDebuggerUrl && page && page.id) {
            const bs = new CdpSession(version.webSocketDebuggerUrl);
            await bs.connect();
            try {
              await minimizeBrowserWindow(bs, page.id);
            } finally {
              await bs.close();
            }
          }
          if (prevFrontPid) {
            await activatePidOnMac(prevFrontPid, { requireChrome: false });
          }
        } catch {
          // Best-effort initial background minimize
        }
      }
      return {
        alreadyRunning: false,
        launched: true,
        background,
        port,
        profileDir: config.chromeProfileDir,
        url: initialUrl,
      };
    }
    await sleep(300);
  }
  throw new Error(`Chrome remote debugging port ${port} did not become ready within 15s.`);
}

async function attachToBrowser(config, stagingDir, { background = false, autoLaunch = true } = {}) {
  const port = config.remoteDebuggingPort;
  let autoLaunched = false;
  if (!(await isPortReady(port))) {
    if (autoLaunch && config.autoLaunchBrowser !== false) {
      await openBrowser(config, "about:blank", { background, revealIfRunning: false });
      autoLaunched = true;
    } else {
      throw new Error(
        `No Chrome CDP instance found on 127.0.0.1:${port}. Run "cnki-research open-browser" first and log in with your institutional account.`,
      );
    }
  }
  const version = await httpRequestJson("GET", `http://127.0.0.1:${port}/json/version`);
  if (!version.webSocketDebuggerUrl) {
    throw new Error("Chrome /json/version did not expose webSocketDebuggerUrl.");
  }

  const browserSession = new CdpSession(version.webSocketDebuggerUrl);
  await browserSession.connect();

  const pageTarget = await getOrCreateDedicatedTab(port, browserSession, { background });
  const pageSession = new CdpSession(pageTarget.webSocketDebuggerUrl);
  await pageSession.connect();
  await pageSession.send("Page.enable");
  await pageSession.send("Runtime.enable");

  let downloadEventsEnabled = false;
  if (stagingDir) {
    await fsp.mkdir(stagingDir, { recursive: true });
    try {
      await browserSession.send("Browser.setDownloadBehavior", {
        behavior: "allow",
        downloadPath: stagingDir,
        eventsEnabled: true,
      });
      downloadEventsEnabled = true;
    } catch {
      try {
        await pageSession.send("Page.setDownloadBehavior", {
          behavior: "allow",
          downloadPath: stagingDir,
        });
      } catch {
        // Fallback polling on isolated stagingDir only (never ~/Downloads)
      }
    }
  }

  let windowState = "unchanged";
  if (background) {
    const minRes = await minimizeBrowserWindow(browserSession, pageTarget.id);
    if (minRes.ok) windowState = "minimized";
  } else {
    const revRes = await revealBrowserWindow(browserSession, {
      targetId: pageTarget.id,
      pageSession,
      port,
    });
    if (revRes.ok) windowState = "normal";
  }

  return {
    browserSession,
    pageSession,
    pageTarget,
    downloadEventsEnabled,
    background,
    autoLaunched,
    windowState,
  };
}

const VERIFY_URL_RE = /bar\.cnki\.net\/bar\/verify(?!\/verifySuccess)|verify\.cnki\.net|cnki\.net\/verify\b|\/captcha\b/i;
const VERIFY_SUCCESS_URL_RE = /bar\.cnki\.net\/bar\/verify\/verifySuccess/i;
const LOGIN_URL_RE = /login\.cnki\.net|fsso\.cnki\.net|passport\.cnki\.net/i;

/**
 * Passively waits for the human user to finish manual CAPTCHA verification or login in the revealed Chrome window.
 * Strictly read-only observation: NEVER interacts with, clicks, solves, or bypasses any verification/login controls.
 */
async function waitForManualCompletion({
  browserSession,
  pageSession = null,
  pageTargetId = null,
  pauseTargetId = null,
  reason = "captcha",
  port = null,
  timeoutMs = 300000,
  pollMs = 1200,
  checkExpression = "",
  log = console.log,
} = {}) {
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(1000, timeoutMs);
  const stepMs = Math.max(150, pollMs);
  const isSeparatePopup = Boolean(pauseTargetId && pageTargetId && pauseTargetId !== pageTargetId);

  let eventSignal = null;
  let popupClosed = false;
  let downloadTriggered = false;
  let downloadCompleted = false;

  if (browserSession && typeof browserSession.send === "function") {
    try {
      await browserSession.send("Target.setDiscoverTargets", { discover: true });
    } catch {
      // Optional on mock sessions
    }
  }

  const offTargetChanged = browserSession && typeof browserSession.on === "function"
    ? browserSession.on("Target.targetInfoChanged", (params) => {
      const info = params && params.targetInfo ? params.targetInfo : params;
      const tid = info && typeof info.targetId === "string" ? info.targetId : "";
      const url = info && typeof info.url === "string" ? info.url : "";
      if (!url) return;
      if (pauseTargetId && tid && tid !== pauseTargetId) return;
      if (reason === "captcha" && VERIFY_SUCCESS_URL_RE.test(url)) {
        eventSignal = "verify_success_url";
      } else if (reason === "captcha" && isSeparatePopup && !VERIFY_URL_RE.test(url) && /cnki\.net/i.test(url)) {
        eventSignal = "popup_verify_cleared";
      } else if (reason === "login" && isSeparatePopup && !LOGIN_URL_RE.test(url) && !VERIFY_URL_RE.test(url) && /cnki\.net/i.test(url)) {
        eventSignal = "popup_login_returned_cnki";
      }
    })
    : () => {};

  const offTargetDestroyed = browserSession && typeof browserSession.on === "function"
    ? browserSession.on("Target.targetDestroyed", (params) => {
      if (isSeparatePopup && params && params.targetId === pauseTargetId) {
        popupClosed = true;
      }
    })
    : () => {};

  const offDlBegin = browserSession && typeof browserSession.on === "function"
    ? browserSession.on("Browser.downloadWillBegin", () => {
      if (reason === "captcha") {
        downloadTriggered = true;
      }
    })
    : () => {};

  const offDlProg = browserSession && typeof browserSession.on === "function"
    ? browserSession.on("Browser.downloadProgress", (params) => {
      if (downloadTriggered && params && (params.state === "completed" || params.state === "canceled")) {
        downloadCompleted = true;
      }
    })
    : () => {};

  const offFrameNav = pageSession && typeof pageSession.on === "function"
    ? pageSession.on("Page.frameNavigated", (params) => {
      const frame = params && params.frame;
      if (!frame || frame.parentId) return;
      const url = typeof frame.url === "string" ? frame.url : "";
      if (reason === "captcha" && VERIFY_SUCCESS_URL_RE.test(url)) {
        eventSignal = "frame_verify_success";
      }
    })
    : () => {};

  const reasonLabel = reason === "login" ? "机构/账号登录" : "安全/滑块验证";
  log(`  -> 已自动弹出 Chrome，正在被动等待你手动完成${reasonLabel}（最长等待 ${Math.round(timeoutMs / 1000)}s，通过后自动退回后台继续；可按 Ctrl+C 中断）...`);

  let clearStreak = 0;
  let lastProgressLogAt = startedAt;

  try {
    while (Date.now() < deadline) {
      if (eventSignal) {
        if (isSeparatePopup && pauseTargetId && eventSignal === "verify_success_url") {
          try { await browserSession.send("Target.closeTarget", { targetId: pauseTargetId }); } catch { /* ignore */ }
        }
        return { cleared: true, signal: eventSignal, elapsedMs: Date.now() - startedAt };
      }

      if (downloadTriggered) {
        // Wait briefly for in-flight download triggered by verification redirect to settle
        const settleEnd = Math.min(deadline, Date.now() + 4000);
        while (!downloadCompleted && Date.now() < settleEnd) {
          await sleep(250);
        }
        return { cleared: true, signal: "download_started_after_verify", elapsedMs: Date.now() - startedAt };
      }

      if (popupClosed) {
        return { cleared: true, signal: "popup_tab_closed", elapsedMs: Date.now() - startedAt };
      }

      // Check popup tab URL via /json/list if waiting on a separate popup tab
      if (isSeparatePopup && port) {
        try {
          const list = await httpRequestJson("GET", `http://127.0.0.1:${port}/json/list`, 2000);
          const hit = Array.isArray(list) ? list.find((t) => t && t.id === pauseTargetId) : null;
          if (!hit) {
            return { cleared: true, signal: "popup_tab_closed", elapsedMs: Date.now() - startedAt };
          }
          const url = typeof hit.url === "string" ? hit.url : "";
          if (reason === "captcha") {
            if (VERIFY_SUCCESS_URL_RE.test(url)) {
              try { await browserSession.send("Target.closeTarget", { targetId: pauseTargetId }); } catch { /* ignore */ }
              return { cleared: true, signal: "verify_success_tab", elapsedMs: Date.now() - startedAt };
            }
            if (url && !VERIFY_URL_RE.test(url) && /cnki\.net/i.test(url)) {
              clearStreak += 1;
              if (clearStreak >= 2) {
                return { cleared: true, signal: "popup_verify_cleared", elapsedMs: Date.now() - startedAt };
              }
            } else {
              clearStreak = 0;
            }
          } else if (reason === "login") {
            if (url && !LOGIN_URL_RE.test(url) && !VERIFY_URL_RE.test(url) && /cnki\.net/i.test(url)) {
              clearStreak += 1;
              if (clearStreak >= 2) {
                return { cleared: true, signal: "popup_login_returned_cnki", elapsedMs: Date.now() - startedAt };
              }
            } else {
              clearStreak = 0;
            }
          }
        } catch {
          // Transient poll error
        }
      } else if (pageSession && typeof pageSession.send === "function" && checkExpression) {
        // Waiting on the main attached tab (same-tab redirect or in-page modal/overlay)
        try {
          const evalRes = await pageSession.send("Runtime.evaluate", {
            expression: checkExpression,
            returnByValue: true,
          });
          const st = evalRes && evalRes.result ? evalRes.result.value : null;
          if (st) {
            if (reason === "captcha") {
              if (st.isVerifySuccess) {
                return { cleared: true, signal: "verify_success_page", elapsedMs: Date.now() - startedAt };
              }
              if (!st.hasVerify && !st.needsLogin) {
                clearStreak += 1;
                if (clearStreak >= 2) {
                  return { cleared: true, signal: "dom_verify_cleared", elapsedMs: Date.now() - startedAt };
                }
              } else {
                clearStreak = 0;
              }
            } else if (reason === "login") {
              const href = typeof st.href === "string" ? st.href : "";
              const onCnkiOrBlank = !href || /cnki\.net/i.test(href) || href === "about:blank";
              if (onCnkiOrBlank && !LOGIN_URL_RE.test(href) && !st.needsLogin && !st.hasVerify) {
                if (st.isLoggedIn) {
                  return { cleared: true, signal: "dom_logged_in", elapsedMs: Date.now() - startedAt };
                }
                clearStreak += 1;
                if (clearStreak >= 2) {
                  return { cleared: true, signal: "dom_login_cleared", elapsedMs: Date.now() - startedAt };
                }
              } else {
                clearStreak = 0;
              }
            }
          }
        } catch {
          // Ignore transient errors while page is navigating/reloading
          clearStreak = 0;
        }
      }

      if (Date.now() - lastProgressLogAt >= 30000) {
        lastProgressLogAt = Date.now();
        const remain = Math.max(0, Math.round((deadline - Date.now()) / 1000));
        log(`  -> 仍在等待人工完成${reasonLabel}（剩余约 ${remain}s）...`);
      }
      await sleep(stepMs);
    }
    return { cleared: false, reason: "timeout", elapsedMs: Date.now() - startedAt };
  } finally {
    offTargetChanged();
    offTargetDestroyed();
    offDlBegin();
    offDlProg();
    offFrameNav();
  }
}

module.exports = {
  sleep,
  isPortReady,
  openBrowser,
  attachToBrowser,
  minimizeBrowserWindow,
  revealBrowserWindow,
  waitForManualCompletion,
};
