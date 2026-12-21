import { expect, test } from "bun:test";
import { resolve } from "node:path";

// 各页面使用独立 DOM，避免 React 事件绑定、路由和请求替身在整套测试中串用。
for (const [name, fixture] of [
    ["官方素材审核、角色快照、音频试听与分页", "admin-official-asset-recommendations"],
    ["管理设置切换开关或隐藏字段后仍提交完整配置", "admin-settings-preservation"],
    ["电商知识库只展示当前筛选的结果", "admin-ecommerce-knowledge"],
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
