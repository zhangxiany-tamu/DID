// Tests for `./install.sh --check`, the prerequisite check: it reports what is
// installed and what is missing, and writes nothing. Each test runs it with a
// temporary HOME and a PATH that holds only node, Rscript (when installed) and
// the system directories, so the user's own setup is neither read nor touched
// (and, with no claude CLI on that PATH, did-mcp is never started).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const which = (name) => {
  const found = spawnSync("bash", ["-c", `command -v ${name}`], { encoding: "utf8" });
  return found.status === 0 ? found.stdout.trim() : null;
};
const RSCRIPT = process.env.R_PATH || which("Rscript");

function sandbox() {
  const home = mkdtempSync(join(tmpdir(), "did-check-home-"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  if (RSCRIPT) symlinkSync(RSCRIPT, join(bin, "Rscript"));
  return { home, path: `${bin}:/usr/bin:/bin` };
}

function check({ home, path }, extraArgs = []) {
  const env = { ...process.env, HOME: home, PATH: path };
  delete env.R_PATH;
  return spawnSync("bash", [join(ROOT, "install.sh"), "--check", ...extraArgs], { encoding: "utf8", env });
}

// Every entry under `dir` with its size and modification time, so a file
// written and a folder touched both show up.
function snapshot(dir) {
  const entries = [];
  const walk = (folder) => {
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      const stat = lstatSync(path);
      entries.push(`${relative(dir, path)} ${stat.size} ${stat.mtimeMs}`);
      if (stat.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return entries;
}

// An Rscript stand-in that prints `lines` for the installer's dry run.
function fakeRscript(home, lines) {
  const path = join(home, "fake-Rscript");
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' ${lines.map((line) => `'${line}'`).join(" ")}\n`);
  chmodSync(path, 0o755);
  return path;
}

test("--check reports missing links, exits 1, and writes nothing", () => {
  const box = sandbox();
  try {
    const before = snapshot(box.home);
    const out = check(box);
    assert.equal(out.status, 1, out.stdout + out.stderr);
    assert.match(out.stdout, /\[OK\]\s+Node\.js v\d+/);
    assert.match(out.stdout, /\[MISSING\]\s+skill/);
    assert.match(out.stdout, /\[MISSING\]\s+workflow/);
    assert.match(out.stdout, /claude CLI is not on PATH/);
    assert.deepEqual(snapshot(box.home), before, "the check must not write anywhere under HOME");
  } finally {
    rmSync(box.home, { recursive: true, force: true });
  }
});

test("--check reads the installer's package summary, and survives output without one", () => {
  const box = sandbox();
  try {
    const cases = [
      [["Required: 13 / 13 available"], /\[OK\]\s+R packages: all 13 required packages are installed/],
      [["[PLAN] did2s    install from CRAN", "Required: 12 / 13 available"],
        /\[MISSING\]\s+R packages: 12 of 13 required packages are installed; missing: did2s/],
      [["something unexpected"], /\[MISSING\]\s+R packages: the installer's dry run printed no summary \(something unexpected\)/],
    ];
    for (const [lines, expected] of cases) {
      const out = check(box, ["--r-path", fakeRscript(box.home, lines)]);
      assert.match(out.stdout, expected, out.stdout + out.stderr);
      assert.match(out.stdout, /\[MISSING\]\s+workflow/, "the check goes on after the R packages line");
    }
  } finally {
    rmSync(box.home, { recursive: true, force: true });
  }
});

test("--check accepts existing links and reports the R packages", () => {
  const box = sandbox();
  try {
    mkdirSync(join(box.home, ".claude", "skills"), { recursive: true });
    mkdirSync(join(box.home, ".claude", "workflows"), { recursive: true });
    symlinkSync(join(ROOT, "skill"), join(box.home, ".claude", "skills", "did-analysis"));
    symlinkSync(join(ROOT, "workflow", "did-pipeline.js"),
      join(box.home, ".claude", "workflows", "did-pipeline.js"));
    const out = check(box);
    assert.match(out.stdout, /\[OK\]\s+skill/);
    assert.match(out.stdout, /\[OK\]\s+workflow/);
    if (RSCRIPT) {
      assert.match(out.stdout, /\[(OK|MISSING)\]\s+R packages/);
    } else {
      assert.match(out.stdout, /\[MISSING\]\s+Rscript/);
    }
  } finally {
    rmSync(box.home, { recursive: true, force: true });
  }
});
