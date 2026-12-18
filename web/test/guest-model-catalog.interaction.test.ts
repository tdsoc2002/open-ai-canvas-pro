import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("创作端仅在登录期间显示并请求模型报价", () => {
    const result = Bun.spawnSync([process.execPath, "test", "./test/fixtures/guest-model-catalog.harness.tsx"], { cwd: resolve(import.meta.dir, ".."), timeout: 20000 });
    if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr));
    expect(result.exitCode).toBe(0);
}, 25000);
