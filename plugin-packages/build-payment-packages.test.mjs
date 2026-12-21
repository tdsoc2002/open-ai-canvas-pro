import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const ids = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory() && d.name.startsWith("official-payment-")).map((d) => d.name);
const arm64 = { PAYMENT_PLUGIN_GOOS: "linux", PAYMENT_PLUGIN_GOARCH: "arm64" };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "yingce-payment-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const packages = join(dir, "plugin-packages");
  await mkdir(packages);
  await mkdir(join(dir, "backend"));
  await mkdir(join(dir, "bin"));
  for (const name of ["build-packages.sh", "embed-documentation.mjs", "package-directories.mjs"]) {
    await cp(join(root, name), join(packages, name));
  }
  for (const id of ids) {
    const plugin = join(packages, id);
    await mkdir(join(plugin, "backend"), { recursive: true });
    await mkdir(join(plugin, "docs"));
    await writeFile(join(plugin, "manifest.json"), JSON.stringify({ id, version: "1.0.0" }));
    await writeFile(join(plugin, "README.md"), id);
    await writeFile(join(plugin, "docs/interface.md"), "interface");
    await writeFile(join(plugin, "backend/provider"), "previous");
    await writeFile(join(plugin, "backend/provider-linux-amd64"), "previous");
    await writeFile(join(plugin, "backend/provider-windows-arm64.exe.tmp"), "stale");
    await writeFile(plugin + ".yingce-plugin", "previous archive");
  }
  // Inject failures at the last plugin, after earlier candidates have been produced.
  await writeFile(join(dir, "bin/go"), `#!/bin/sh
set -eu
case "$1" in
  build)
    while [ "$1" != -o ]; do shift; done
    if [ "$3" = ./cmd/payment-epay ] && [ "$INJECT" = build ]; then exit 1; fi
    printf 'GOOS=%s\\nGOARCH=%s\\nCGO_ENABLED=%s\\n' "$GOOS" "$GOARCH" "$CGO_ENABLED" > "$2"
    ;;
  version)
    case "$3:$INJECT" in */official-payment-epay/*:metadata) sed 's/GOARCH=arm64/GOARCH=amd64/' "$3" ;; *) cat "$3" ;; esac
    ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  await writeFile(join(dir, "bin/zip"), `#!/bin/sh
if [ "$INJECT" = zip ] && [ "$(basename "$PWD")" = official-payment-epay ]; then exit 1; fi
PATH="$ORIGINAL_PATH" exec zip "$@"
`, { mode: 0o755 });

  function build(overrides, inject = "", args = ["--payments-only"]) {
    const env = { ...process.env, ORIGINAL_PATH: process.env.PATH, PATH: join(dir, "bin") + ":" + process.env.PATH, INJECT: inject };
    for (const name of ["PAYMENT_PLUGIN_GOOS", "PAYMENT_PLUGIN_GOARCH", "PAYMENT_PLUGIN_CGO_ENABLED"]) delete env[name];
    return spawnSync("sh", ["plugin-packages/build-packages.sh", ...args], { cwd: dir, env: { ...env, ...overrides }, encoding: "utf8" });
  }
  return { dir, packages, build };
}

test("payment builds reject invalid targets before changing any files", async (t) => {
  const { dir, packages, build } = await fixture(t);
  const before = join(dir, "before");
  await cp(packages, before, { recursive: true });
  for (const input of [
    { PAYMENT_PLUGIN_GOARCH: "arm64" },
    { PAYMENT_PLUGIN_GOOS: "linux" },
    { ...arm64, PAYMENT_PLUGIN_GOARCH: "386" },
    { ...arm64, PAYMENT_PLUGIN_GOOS: "freebsd" },
    { ...arm64, PAYMENT_PLUGIN_CGO_ENABLED: "2" },
  ]) {
    const result = build(input);
    assert.equal(result.status, 2, JSON.stringify(input) + result.stderr);
    execFileSync("diff", ["-qr", before, packages]);
  }
});

test("a failed payment build, metadata check or zip preserves all previous packages", async (t) => {
  const { dir, packages, build } = await fixture(t);
  const before = join(dir, "before");
  await cp(packages, before, { recursive: true });
  for (const inject of ["build", "metadata", "zip"]) {
    const result = build(arm64, inject);
    assert.equal(result.status, 1, inject + result.stderr);
    execFileSync("diff", ["-qr", before, packages]);
  }
});

test("a single-platform build ships only fresh payment backends", async (t) => {
  const { packages, build } = await fixture(t);
  await mkdir(join(packages, "unfinished-protocol"));
  await writeFile(join(packages, "unfinished-protocol/manifest.json"), "{");
  const result = build(arm64);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(join(packages, "unfinished-protocol/manifest.json"), "utf8"), "{");
  for (const id of ids) {
    const plugin = join(packages, id);
    const members = execFileSync("unzip", ["-Z1", plugin + ".yingce-plugin"], { encoding: "utf8" }).trim().split("\n");
    assert.deepEqual(members.filter((name) => name.startsWith("backend/")), ["backend/provider", "backend/provider-linux-arm64"]);
    assert.match(await readFile(join(plugin, "backend/provider"), "utf8"), /GOARCH=arm64/);
    assert.deepEqual(await readFile(join(plugin, "backend/provider-linux-arm64")), await readFile(join(plugin, "backend/provider")));
  }
});

test("the full build keeps the six-platform payment packages and includes other plugins", async (t) => {
  const { packages, build } = await fixture(t);
  const protocol = join(packages, "example");
  await mkdir(join(protocol, "docs"), { recursive: true });
  await writeFile(join(protocol, "manifest.json"), JSON.stringify({ id: "example", version: "1.0.0" }));
  await writeFile(join(protocol, "README.md"), "example");
  await writeFile(join(protocol, "docs/interface.md"), "example interface");
  const result = build({}, "", []);
  assert.equal(result.status, 0, result.stderr);
  const manifest = execFileSync("unzip", ["-p", protocol + ".yingce-plugin", "manifest.json"], { encoding: "utf8" });
  assert.match(JSON.parse(manifest).documentation, /example interface/);
  for (const id of ids) {
    const backend = join(packages, id, "backend");
    assert.deepEqual((await readdir(backend)).sort(), [
      "provider", "provider-darwin-amd64", "provider-darwin-arm64", "provider-linux-amd64", "provider-linux-arm64",
      "provider-windows-amd64.exe", "provider-windows-arm64.exe",
    ]);
    assert.deepEqual(await readFile(join(backend, "provider")), await readFile(join(backend, "provider-linux-amd64")));
  }
});
