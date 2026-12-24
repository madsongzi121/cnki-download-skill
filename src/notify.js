"use strict";

const { execFile } = require("child_process");

function sendPauseNotification({ title, message, enabled = true } = {}) {
  if (!enabled) return Promise.resolve({ sent: false, reason: "disabled" });
  const safeTitle = String(title || "CNKI Research Suite");
  const safeMsg = String(message || "任务已保存断点暂停，请检查 Chrome 窗口。");

  if (process.platform === "darwin") {
    const script = [
      "on run argv",
      '  display notification (item 1 of argv) with title (item 2 of argv) sound name "Glass"',
      "end run",
    ].join("\n");
    return new Promise((resolve) => {
      execFile("osascript", ["-e", script, safeMsg, safeTitle], { timeout: 3000 }, (error) => {
        if (error) {
          try { process.stderr.write("\x07"); } catch { /* ignore */ }
          resolve({ sent: false, reason: error.message });
          return;
        }
        resolve({ sent: true, method: "osascript" });
      });
    });
  }

  // Non-macOS fallback: terminal bell only, never throw
  try { process.stderr.write("\x07"); } catch { /* ignore */ }
  return Promise.resolve({ sent: false, reason: `unsupported_platform:${process.platform}` });
}

module.exports = { sendPauseNotification };
