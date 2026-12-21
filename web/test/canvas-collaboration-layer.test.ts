import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("real collaboration layer shares its connection and projects presence through the live viewport", () => {
    const result = Bun.spawnSync([process.execPath, "test", "./test/fixtures/canvas-collaboration.harness.tsx"], { cwd: resolve(import.meta.dir, ".."), timeout: 15000 });
    const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
    expect(output).toContain("5 pass");
    expect(output).toContain("0 fail");
    expect(result.exitCode).toBe(0);
});

// 工作区在模块首次导入时按地址解析，各自使用独立窗口和模块缓存。
for (const team of [false, true]) {
    test(`${team ? "团队" : "个人"}画布完成首次云端保存后才开始协作`, () => {
        const result = Bun.spawnSync([process.execPath, "test", "./test/fixtures/canvas-realtime-start.harness.tsx"], {
            cwd: resolve(import.meta.dir, ".."),
            env: { ...process.env, CANVAS_MOCK_TEAM: team ? "1" : "0" },
            timeout: 20000,
        });
        const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
        expect(result.exitCode, output).toBe(0);
        expect(output).toContain("1 pass");
    }, 25000);
}
