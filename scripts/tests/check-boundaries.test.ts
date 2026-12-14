/**
 * The boundary check (scripts/check-boundaries.mjs) on a tree written for each test: one planted violation of every
 * kind it should report, and the forms it must let pass.
 */
import { describe, it, expect, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SCRIPT = join(import.meta.dirname, "..", "check-boundaries.mjs");
const roots: string[] = [];

/** Writes the files under <root>/packages and runs the check there: its exit code and the lines it reported. */
function check(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "boundaries-"));
  roots.push(root);
  for (const [path, text] of Object.entries({ "core/src/index.ts": "export {};\n", ...files })) {
    const file = join(root, "packages", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const run = spawnSync(process.execPath, [SCRIPT, `--root=${root}`], { encoding: "utf8" });
  const lines = run.stderr.split("\n").filter((l) => l.startsWith("packages/")).sort();
  return { status: run.status, lines };
}

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe("check-boundaries", () => {
  it("passes a tree that keeps the rules, with the forms that are allowed", () => {
    const r = check({
      "core/src/a.ts": "// Taken from ondata's ckan-mcp-server.\n * ondata's ckan code, in a block comment\nexport const d = () => import(\"node:\" + \"dns\");\n",
      "core/src/node/http.ts": "import { createServer } from \"node:http\";\nimport express from \"express\";\n",
      "core/tests/a.test.ts": "import { readFileSync } from \"node:fs\";\n",
      "profile-contract/src/index.ts": "export type X = 1;\n",
      "profile-a/src/index.ts": "import \"@ondata-extended/profile-contract\";\nimport \"./own.js\";\nimport \"../../core/src/index.js\";\nexport const t = import(`./${\"x\"}.js`);\n",
      "profile-a/tests/a.test.ts": "import { readFileSync } from \"node:fs\";\n"
    });
    expect(r).toEqual({ status: 0, lines: [] });
  });

  it("reports a planted violation of every kind, one line each", () => {
    const r = check({
      "core/src/word.ts": "const x = \"ckan\"; // ondata's\n",
      "core/src/block.ts": "/* ondata's */ export const u = \"https://dati.gov.it\";\n",
      "core/src/rel.ts": "import \"../../profile-a/src/index.js\";\n",
      "core/src/nm.ts": "import \"../../../node_modules/@ondata-extended/profile-a/src/index.js\";\n",
      "core/src/tpl.ts": "export const f = import(`node:fs`);\n",
      "profile-contract/src/index.ts": "import \"@ondata-extended/profile-a\";\n",
      "profile-a/src/index.ts": "import \"../../profile-b/src/index.js\";\n",
      "profile-a/src/named.ts": "import \"@ondata-extended/profile-b\";\n",
      "profile-b/src/fs.ts": "import { readFileSync } from \"node:fs\";\n"
    });
    expect(r.status).toBe(1);
    expect(r.lines).toEqual([
      "packages/core/src/block.ts:1: backend word \"dati.gov\" in the core",
      "packages/core/src/nm.ts: imports a profile (../../../node_modules/@ondata-extended/profile-a/src/index.js)",
      "packages/core/src/rel.ts: imports a profile (../../profile-a/src/index.js)",
      "packages/core/src/tpl.ts: static import of Node module \"node:fs\" in Workers-reachable code (only packages/core/src/node may)",
      "packages/core/src/word.ts:1: backend word \"ckan\" in the core",
      "packages/profile-a/src/index.ts: profile profile-a imports profile-b",
      "packages/profile-a/src/named.ts: profile profile-a imports profile-b",
      "packages/profile-b/src/fs.ts: static import of Node module \"node:fs\" in Workers-reachable code (only packages/core/src/node may)",
      "packages/profile-contract/src/index.ts: imports a profile (@ondata-extended/profile-a)"
    ]);
  });
});
