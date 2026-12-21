import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
test("工作台报价和提交共用独立图片比例、分辨率和视频音轨设置", () => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./fixtures/workbench-video-submission.fixture.tsx", import.meta.url))], { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8", timeout: 30000 });
    expect({ status: result.status, output: result.stdout + result.stderr }).toEqual({ status: 0, output: expect.stringContaining("workbench media submission: passed") });
}, 35000);
