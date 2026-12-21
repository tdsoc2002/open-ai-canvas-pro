import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("用户设置的消费日报、反馈与长期记忆支持失败重试、切换账号和提交同步", () => {
    const result = Bun.spawnSync([process.execPath, "test", "./test/fixtures/user-settings.harness.tsx"], { cwd: resolve(import.meta.dir, ".."), timeout: 30000 });
    const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
    expect(result.exitCode, output).toBe(0);
    expect(output).toContain("5 pass");
}, 35000);
