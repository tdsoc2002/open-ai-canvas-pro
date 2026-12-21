import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("素材编辑弹窗保留分组，阻止空白和重复提交，支持保存失败重试", () => {
    const result = Bun.spawnSync([process.execPath, "test", "./test/fixtures/asset-editor.harness.tsx"], { cwd: resolve(import.meta.dir, ".."), timeout: 30000 });
    const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
    expect(result.exitCode, output).toBe(0);
    expect(output).toMatch(/\b[1-9]\d* pass\b/);
}, 35000);
