import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const FIXTURE_DIR = join(ROOT, "crates", "hp-repo", "tests", "blueprint_factory");

export const factory = await import(
  pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintNodeFactory.ts")).href
);
export const config = await import(
  pathToFileURL(join(ROOT, "packages/config/src/index.ts")).href
);
export const portsMod = await import(
  pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintPorts.ts")).href
);

function runCheckBlueprint(doc) {
  let out = "";
  try {
    out = execFileSync("cargo", ["run", "-q", "-p", "hp-core", "--example", "check-blueprint"], {
      cwd: ROOT,
      input: JSON.stringify(doc),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (e) {
    out = `${e?.stdout ?? ""}${e?.stderr ?? ""}`;
  }
  return String(out).replace(/\u001b\[[0-9;]*m/g, "");
}

export const rustErrorCount = (doc) => {
  const plain = runCheckBlueprint(doc);
  return Number(/硬错误 \(([0-9]+)\)/.exec(plain)?.[1] ?? "-1");
};

export const rustErrorLines = (doc) => {
  const plain = runCheckBlueprint(doc);
  if (/硬错误 \([0-9]+\)/.test(plain) === false) {
    return null;
  }
  return plain
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("E "))
    .map((l) => l.slice(2).trim());
};

export const rustWarnings = (doc) => {
  const plain = runCheckBlueprint(doc);
  const block = /软告警\/未接通 \(([0-9]+)\):([\s\S]*)$/.exec(plain);
  if (!block) {
    return null;
  }
  return block[2]
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("W "))
    .map((l) => l.slice(2).trim());
};

export const results = [];
export const eqList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
export const check = (label, ok, detail = "") => {
  results.push({ label, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
};

export function resetFixtureDir() {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  for (const stale of readdirSync(FIXTURE_DIR)) {
    if (stale.endsWith(".json")) {
      rmSync(join(FIXTURE_DIR, stale));
    }
  }
}

export const written = [];
export const writeFixture = (name, doc) => {
  const clean = config.forUserSave(doc);
  writeFileSync(join(FIXTURE_DIR, `${name}.json`), JSON.stringify(clean), "utf8");
  written.push(name);
};

export const defaults = () => JSON.parse(JSON.stringify(config.DEFAULT_BLUEPRINT));
export const hasEdge = (doc, from, to, kind) =>
  doc.edges.some((e) => e.from === from && e.to === to && e.kind === kind);

export { execFileSync, spawnSync };
