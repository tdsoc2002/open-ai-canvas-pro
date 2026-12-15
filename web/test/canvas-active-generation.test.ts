import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("画布活跃任务浮层计数、列表补位和节点状态同步", () => {
    const result = Bun.spawnSync([process.execPath, "test", "./test/fixtures/canvas-active-generation.harness.tsx"], { cwd: resolve(import.meta.dir, ".."), timeout: 15000 });
    const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
    expect(result.exitCode, output).toBe(0);
    expect(output).toContain("2 pass");
});
