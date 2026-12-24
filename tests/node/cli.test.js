"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const CLI = path.resolve(__dirname, "../../bin/cnki-research.js");

function runCliProc(args, env = {}) {
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      env: { ...process.env, ...env },
      encoding: "utf8",
    });
    return { status: 0, stdout, stderr: "" };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ? err.stdout.toString() : "",
      stderr: err.stderr ? err.stderr.toString() : "",
    };
  }
}

test("CLI --help succeeds", () => {
  const res = runCliProc(["--help"]);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /cnki-research/);
  assert.match(res.stdout, /退出码/);
});

test("CLI rejects invalid numeric options with exit code 2", () => {
  for (const bad of ["abc", "0", "-5", "3.14"]) {
    const res = runCliProc(["collect", "demo", "--top-n", bad]);
    assert.equal(res.status, 2, `Expected exit 2 for --top-n ${bad}`);
  }
  const badPort = runCliProc(["open-browser", "--port", "notanumber"]);
  assert.equal(badPort.status, 2);
  const badField = runCliProc(["collect", "demo", "--field", "INVALID"]);
  assert.equal(badField.status, 2);
  const badSort = runCliProc(["collect", "demo", "--sort", "nonsense"]);
  assert.equal(badSort.status, 2);
});

test("CLI rejects missing project id and unknown command with exit code 2", () => {
  assert.equal(runCliProc(["init"]).status, 2);
  assert.equal(runCliProc(["nonexistent-cmd"]).status, 2);
});

test("CLI doctor, init, and status work inside isolated CNKI_PROJECTS_DIR", () => {
  const tmpProjects = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-cli-test-"));
  try {
    const doc = runCliProc(["doctor", "--json"], { CNKI_PROJECTS_DIR: tmpProjects });
    assert.equal(doc.status, 0);
    const diag = JSON.parse(doc.stdout);
    assert.equal(diag.ok, true);
    assert.ok(diag.checks.find((c) => c.name === "node").ok);
    assert.ok(diag.checks.find((c) => c.name === "python").ok);
    assert.ok(diag.checks.find((c) => c.name === "pypdf").ok);

    const init = runCliProc(
      ["init", "proj_a", "--topic", "疼痛管理服务设计", "--group", "服务设计,交互", "--group", "疼痛,护理"],
      { CNKI_PROJECTS_DIR: tmpProjects },
    );
    assert.equal(init.status, 0);

    const st = runCliProc(["status", "proj_a", "--json"], { CNKI_PROJECTS_DIR: tmpProjects });
    assert.equal(st.status, 0);
    const statusObj = JSON.parse(st.stdout);
    assert.equal(statusObj.projectId, "proj_a");
    assert.equal(statusObj.topic, "疼痛管理服务设计");
    assert.equal(statusObj.catalogCount, 0);
    assert.equal(statusObj.notesTotal, 0);
  } finally {
    fs.rmSync(tmpProjects, { recursive: true, force: true });
  }
});

test("CLI import-notes validates --file and runs full Path B E-Study workflow", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cnki-pathb-cli-"));
  try {
    const tmpProjects = path.join(tmpRoot, "projects");
    const env = { CNKI_PROJECTS_DIR: tmpProjects };

    // Missing --file should exit 2
    assert.equal(runCliProc(["import-notes", "proj_b"], env).status, 2);

    assert.equal(
      runCliProc(["init", "proj_b", "--topic", "疼痛管理服务设计", "--group", "服务设计", "--group", "疼痛"], env).status,
      0,
    );

    const risPath = path.join(tmpRoot, "export.ris");
    fs.writeFileSync(
      risPath,
      [
        "TY  - JOUR",
        "TI  - 三叉神经痛患者护理服务设计研究",
        "AU  - 张三",
        "JO  - 中国疼痛医学杂志",
        "PY  - 2025",
        "DO  - 10.1234/pb.1",
        "AB  - 疼痛管理摘要",
        "KW  - 疼痛管理",
        "KW  - 服务设计",
        "ER  - ",
        "",
      ].join("\n"),
      "utf8",
    );
    assert.equal(runCliProc(["import", "proj_b", "--file", risPath], env).status, 0);

    const rankRes = runCliProc(["rank", "proj_b"], env);
    assert.equal(rankRes.status, 0);
    const rankJson = JSON.parse(rankRes.stdout);
    assert.ok(fs.existsSync(rankJson.estudyRisPath));
    assert.ok(fs.existsSync(rankJson.estudyRefworksPath));

    assert.equal(runCliProc(["audit", "proj_b"], env).status, 0);

    const noteMd = path.join(tmpRoot, "notes.md");
    fs.writeFileSync(
      noteMd,
      "## 三叉神经痛患者护理服务设计研究\n> 混合研究方法有效提升了服务体验 [p.5]\n- 建议纳入 #方法 #疼痛管理\n",
      "utf8",
    );
    const impNotes = runCliProc(["import-notes", "proj_b", "--file", noteMd], env);
    assert.equal(impNotes.status, 0);
    const impJson = JSON.parse(impNotes.stdout);
    assert.equal(impJson.matched, 1);

    const revRes = runCliProc(["review-prep", "proj_b"], env);
    assert.equal(revRes.status, 0);
    const revJson = JSON.parse(revRes.stdout);
    assert.equal(revJson.withNotesCount, 1);
    assert.ok(fs.existsSync(revJson.thematicClustersPath));
    assert.ok(fs.existsSync(revJson.reviewOutlinePath));

    const stRes = runCliProc(["status", "proj_b", "--json"], env);
    assert.equal(stRes.status, 0);
    const st = JSON.parse(stRes.stdout);
    assert.equal(st.notesTotal, 1);
    assert.equal(st.notesMatched, 1);
    assert.equal(st.papersWithNotes, 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
