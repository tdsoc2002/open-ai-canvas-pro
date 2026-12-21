import { expect, test } from "bun:test";
import { resolve } from "node:path";

for (const [name, fixture] of [
    ["任务中心分组、重试、状态更新与创建校验", "task-center-page"],
    ["短剧列表保存后返回与删除末页", "drama-library-page"],
]) {
    test(
        name,
        () => {
            const result = Bun.spawnSync([process.execPath, "test", `./test/fixtures/${fixture}.harness.tsx`], { cwd: resolve(import.meta.dir, ".."), timeout: 30000 });
            const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
            expect(result.exitCode, output).toBe(0);
            expect(output).toMatch(/\b[1-9]\d* pass\b/);
        },
        35000,
    );
}
