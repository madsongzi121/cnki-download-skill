"use strict";

const { execFile } = require("child_process");

class PythonBridge {
  constructor(config) {
    this.pythonBinary = config.pythonBinary;
    this.pythonDir = config.pythonDir;
    this.timeoutMs = config.pythonTimeoutMs || 60000;
  }

  run(args, { expectJson = true, timeoutMs } = {}) {
    const env = {
      ...process.env,
      PYTHONPATH: process.env.PYTHONPATH
        ? `${this.pythonDir}:${process.env.PYTHONPATH}`
        : this.pythonDir,
      PYTHONIOENCODING: "utf-8",
    };

    return new Promise((resolve, reject) => {
      execFile(
        this.pythonBinary,
        ["-m", "cnki_tools", ...args],
        {
          env,
          timeout: timeoutMs || this.timeoutMs,
          maxBuffer: 20 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          const outText = (stdout || "").trim();
          const errText = (stderr || "").trim();
          if (error) {
            // Try parsing JSON error payload if verify-pdf exited 1 with structured JSON
            if (expectJson && outText) {
              try {
                const parsed = JSON.parse(outText);
                resolve({ ok: false, exitCode: error.code ?? 1, data: parsed, stderr: errText });
                return;
              } catch {
                // fall through
              }
            }
            const err = new Error(
              `Python tool failed (${args.join(" ")}): ${errText || outText || error.message}`,
            );
            err.exitCode = error.code ?? 1;
            err.stderr = errText;
            err.stdout = outText;
            reject(err);
            return;
          }
          if (!expectJson) {
            resolve({ ok: true, exitCode: 0, text: outText, stderr: errText });
            return;
          }
          try {
            const data = outText ? JSON.parse(outText) : {};
            resolve({ ok: true, exitCode: 0, data, stderr: errText });
          } catch (parseErr) {
            reject(new Error(`Invalid JSON from python tool (${args[0]}): ${parseErr.message}\nOutput: ${outText.slice(0, 500)}`));
          }
        },
      );
    });
  }

  async verifyPdf(pdfPath) {
    const res = await this.run(["verify-pdf", "--pdf", pdfPath], { expectJson: true });
    return res.data;
  }

  async extractPdf(pdfPath, outDir, meta = {}, { force = false } = {}) {
    const args = ["extract", "--pdf", pdfPath, "--out-dir", outDir, "--meta-json", JSON.stringify(meta)];
    if (force) args.push("--force");
    const res = await this.run(args, { expectJson: true });
    return res.data;
  }
}

module.exports = { PythonBridge };
