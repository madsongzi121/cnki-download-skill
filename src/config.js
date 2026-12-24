"use strict";

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { execFile } = require("child_process");

const REPO_ROOT = path.resolve(__dirname, "..");
const DEFAULT_CONFIG_PATH = path.join(REPO_ROOT, "config", "default.config.json");
const DEFAULT_JOURNALS_PATH = path.join(REPO_ROOT, "config", "journals", "core_journals.json");
const PYTHON_DIR = path.join(REPO_ROOT, "python");

const EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  CAPTCHA_REQUIRED: 3,
  LOGIN_REQUIRED: 4,
};

function detectChromeBinary() {
  if (process.env.CNKI_CHROME_BIN) return process.env.CNKI_CHROME_BIN;
  if (process.platform === "darwin") {
    const candidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ];
    return candidates.find((p) => fs.existsSync(p)) || candidates[0];
  }
  if (process.platform === "win32") {
    const localApp = process.env.LOCALAPPDATA || "";
    const programFiles = process.env["ProgramFiles"] || "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const candidates = [
      path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      localApp ? path.join(localApp, "Google", "Chrome", "Application", "chrome.exe") : "",
    ].filter(Boolean);
    return candidates.find((p) => fs.existsSync(p)) || candidates[0] || "chrome.exe";
  }
  const linuxCandidates = [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  return linuxCandidates.find((p) => fs.existsSync(p)) || "google-chrome";
}

function resolveMaybeRelative(baseDir, value) {
  if (!value) return value;
  return path.isAbsolute(value) ? value : path.resolve(baseDir, value);
}

function loadConfig(overrides = {}) {
  const rawDefaults = JSON.parse(fs.readFileSync(DEFAULT_CONFIG_PATH, "utf8"));
  let userConfig = {};
  if (overrides.configPath) {
    const cfgPath = path.resolve(overrides.configPath);
    if (!fs.existsSync(cfgPath)) {
      throw new Error(`Config file not found: ${cfgPath}`);
    }
    userConfig = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  }

  const merged = {
    ...rawDefaults,
    ...userConfig,
    ...Object.fromEntries(
      Object.entries(overrides).filter(([k, v]) => k !== "configPath" && v !== undefined && v !== null),
    ),
  };

  // Environment overrides
  if (process.env.CNKI_PROJECTS_DIR && !overrides.projectsDir) {
    merged.projectsDir = process.env.CNKI_PROJECTS_DIR;
  }
  if (process.env.CNKI_CHROME_PROFILE_DIR && !overrides.chromeProfileDir) {
    merged.chromeProfileDir = process.env.CNKI_CHROME_PROFILE_DIR;
  }
  if (process.env.CNKI_PYTHON && !overrides.pythonBinary) {
    merged.pythonBinary = process.env.CNKI_PYTHON;
  }
  if (process.env.CNKI_CHROME_BIN && !overrides.chromeBinary) {
    merged.chromeBinary = process.env.CNKI_CHROME_BIN;
  }
  if (process.env.CNKI_AUTO_WAIT_ON_PAUSE !== undefined && overrides.autoWaitOnPause === undefined) {
    merged.autoWaitOnPause = !/^(0|false|no|off)$/i.test(String(process.env.CNKI_AUTO_WAIT_ON_PAUSE).trim());
  }
  if (process.env.CNKI_MANUAL_WAIT_POLL_MS !== undefined && overrides.manualWaitPollMs === undefined) {
    const p = Number(process.env.CNKI_MANUAL_WAIT_POLL_MS);
    if (Number.isFinite(p) && p >= 50) merged.manualWaitPollMs = Math.floor(p);
  }

  // Enforce safe policy defaults
  merged.captchaPolicy = "checkpoint";
  merged.pdfOnly = true;

  merged.repoRoot = REPO_ROOT;
  merged.pythonDir = PYTHON_DIR;
  merged.defaultJournalsPath = DEFAULT_JOURNALS_PATH;
  merged.projectsDir = resolveMaybeRelative(REPO_ROOT, merged.projectsDir);
  merged.chromeProfileDir = resolveMaybeRelative(REPO_ROOT, merged.chromeProfileDir);
  merged.chromeBinary = merged.chromeBinary || detectChromeBinary();

  return merged;
}

function execText(command, args, timeoutMs = 10000) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        stdout: (stdout || "").trim(),
        stderr: (stderr || "").trim(),
        error: error ? error.message : null,
      });
    });
  });
}

async function runDoctor(config) {
  const checks = [];

  // Node version
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  checks.push({
    name: "node",
    ok: nodeMajor >= 20 && typeof globalThis.WebSocket === "function",
    detail: `v${process.versions.node}${typeof globalThis.WebSocket === "function" ? " (WebSocket ready)" : " (missing WebSocket)"}`,
  });

  // Python version
  const pyVer = await execText(config.pythonBinary, ["--version"]);
  checks.push({
    name: "python",
    ok: pyVer.ok,
    detail: pyVer.ok ? `${config.pythonBinary}: ${pyVer.stdout || pyVer.stderr}` : `${config.pythonBinary} unavailable: ${pyVer.error}`,
  });

  // pypdf import
  const pypdfRes = await execText(config.pythonBinary, [
    "-c",
    "import pypdf; print(pypdf.__version__)",
  ]);
  checks.push({
    name: "pypdf",
    ok: pypdfRes.ok,
    detail: pypdfRes.ok ? `pypdf ${pypdfRes.stdout}` : `pypdf unavailable: ${pypdfRes.stderr || pypdfRes.error}`,
  });

  // Chrome executable
  const chromeExists = Boolean(config.chromeBinary && fs.existsSync(config.chromeBinary));
  checks.push({
    name: "chrome",
    ok: chromeExists,
    detail: chromeExists ? config.chromeBinary : `Chrome not found at ${config.chromeBinary}`,
  });

  // Workspace / projectsDir write permission
  let writeOk = false;
  let writeDetail = "";
  try {
    await fsp.mkdir(config.projectsDir, { recursive: true });
    const probe = path.join(config.projectsDir, `.doctor_probe_${process.pid}`);
    await fsp.writeFile(probe, "ok", "utf8");
    await fsp.unlink(probe);
    writeOk = true;
    writeDetail = `${config.projectsDir} writable`;
  } catch (error) {
    writeDetail = `${config.projectsDir} not writable: ${error.message}`;
  }
  checks.push({
    name: "projects_dir",
    ok: writeOk,
    detail: writeDetail,
  });

  // Core journals registry
  const journalsOk = fs.existsSync(config.defaultJournalsPath);
  checks.push({
    name: "core_journals",
    ok: journalsOk,
    detail: journalsOk ? config.defaultJournalsPath : `Missing ${config.defaultJournalsPath}`,
  });

  // Optional E-Study notes / XLSX dependencies (non-blocking warning)
  const optRes = await execText(config.pythonBinary, [
    "-c",
    "import importlib.util, json; mods=['docx','openpyxl','bs4']; print(json.dumps({m: bool(importlib.util.find_spec(m)) for m in mods}))",
  ]);
  let optDetail = "check unavailable";
  let optAllPresent = false;
  if (optRes.ok && optRes.stdout) {
    try {
      const map = JSON.parse(optRes.stdout);
      const missing = Object.entries(map).filter(([, v]) => !v).map(([k]) => k);
      optAllPresent = missing.length === 0;
      optDetail = optAllPresent
        ? "docx, openpyxl, bs4 ready"
        : `missing optional packages: ${missing.join(", ")} (pip install -r requirements.txt)`;
    } catch {
      optDetail = optRes.stdout;
    }
  }
  checks.push({
    name: "optional_estudy_deps",
    ok: optAllPresent,
    optional: true,
    detail: optDetail,
  });

  const allOk = checks.filter((c) => !c.optional).every((c) => c.ok);
  return { ok: allOk, repoRoot: REPO_ROOT, checks };
}

module.exports = {
  REPO_ROOT,
  DEFAULT_CONFIG_PATH,
  DEFAULT_JOURNALS_PATH,
  PYTHON_DIR,
  EXIT_CODES,
  detectChromeBinary,
  loadConfig,
  runDoctor,
};
