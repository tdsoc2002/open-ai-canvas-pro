import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const script = "verify-payment-packages.sh";

function verify(dir, args, smoke = false, response = "") {
  return spawnSync("sh", [join(dir, script), ...args], {
    encoding: "utf8",
    env: { ...process.env, PAYMENT_PLUGIN_SMOKE_TEST: smoke ? "1" : "0", PAYMENT_TEST_RESPONSE: response },
  });
}

test("canonical payment packages pass all six platform checks", () => {
  const result = verify(root, ["--all", "linux", "amd64"]);
  assert.equal(result.status, 0, result.stderr);
});

test("payment archives require a matching nonempty manifest", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "yingce-payment-manifest-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const id = "official-payment-wechat-native";
  const manifest = join(tmp, id, "manifest.json");
  const archive = join(tmp, id + ".yingce-plugin");
  await cp(join(root, script), join(tmp, script));
  await mkdir(join(tmp, id, "backend"), { recursive: true });
  await cp(join(root, id, "backend/provider"), join(tmp, id, "backend/provider"));
  await cp(join(root, id + ".yingce-plugin"), archive);
  const reject = () => {
    const result = verify(tmp, ["linux", "amd64"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /manifest\.json/);
  };
  await writeFile(manifest, "");
  reject();
  await cp(join(root, "official-payment-epay/manifest.json"), manifest);
  reject();
  await cp(join(root, id, "manifest.json"), manifest);
  execFileSync("zip", ["-q", "-d", archive, "manifest.json"]);
  reject();
});

test("an explicit payment smoke test cannot silently skip a different host OS", () => {
  const target = process.platform === "linux" ? "darwin" : "linux";
  const result = verify(root, [target, "amd64"], true);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /cannot run payment smoke test/);
});

test("payment smoke checks one complete invalid_request response in any field order", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "yingce-payment-rpc-"));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const [os, arch] = execFileSync("go", ["env", "GOHOSTOS", "GOHOSTARCH"], { encoding: "utf8" }).trim().split(/\r?\n/);
  const tag = "backend/provider-" + os + "-" + arch;
  await cp(join(root, script), join(tmp, script));
  await mkdir(join(tmp, "backend"));
  await writeFile(join(tmp, "main.go"), 'package main\nimport "os"\nfunc main(){os.Stdout.WriteString(os.Getenv("PAYMENT_TEST_RESPONSE"))}\n');
  execFileSync("go", ["build", "-o", "backend/provider", "main.go"], { cwd: tmp, env: { ...process.env, GOOS: os, GOARCH: arch, CGO_ENABLED: "0" } });
  await cp(join(tmp, "backend/provider"), join(tmp, tag));
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("official-payment-")) continue;
    const dir = join(tmp, entry.name);
    await cp(join(tmp, "backend"), join(dir, "backend"), { recursive: true });
    await cp(join(root, entry.name, "manifest.json"), join(dir, "manifest.json"));
    execFileSync("zip", ["-q", "-0", join(tmp, entry.name + ".yingce-plugin"), "manifest.json", "backend/provider", tag], { cwd: dir });
  }
  for (const value of ['{"code":"invalid_request", "message":"wrong, \\"input\\" \\u0026", "ok":false}\n', '{"ok":false,"code":"invalid_request"}']) {
    const valid = verify(tmp, [os, arch], true, value);
    assert.equal(valid.status, 0, valid.stderr);
  }
  for (const value of [
    '{"code":"invalid_request"}',
    '{"ok":null,"code":"invalid_request"}',
    '{"ok":true,"code":"invalid_request"}',
    '{"ok":false,"code":"invalid_request",}',
    '{"ok":false,"code":"invalid_request","ok":false}',
    '{"ok":false,"code":"invalid_request","message":"\\q"}',
    '{"ok":false,"code":"invalid_request"}\n{}',
    "",
  ]) {
    const invalid = verify(tmp, [os, arch], true, value);
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /unexpected payment smoke response/);
  }
});

for (const os of ["linux", "darwin", "windows"]) {
  test(os + " rejects an amd64 provider labelled arm64", async (t) => {
    const tmp = await mkdtemp(join(tmpdir(), "yingce-payment-"));
    t.after(() => rm(tmp, { recursive: true, force: true }));
    const id = "official-payment-wechat-native";
    const source = "provider-" + os + "-amd64" + (os === "windows" ? ".exe" : "");
    await cp(join(root, script), join(tmp, script));
    await mkdir(join(tmp, id, "backend"), { recursive: true });
    await cp(join(root, id, "backend", source), join(tmp, id, "backend", "provider"));
    await cp(join(root, id + ".yingce-plugin"), join(tmp, id + ".yingce-plugin"));
    const result = verify(tmp, [os, "arm64"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp("architecture does not match " + os + "/arm64"));
  });
}
