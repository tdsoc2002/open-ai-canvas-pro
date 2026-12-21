import { expect } from "bun:test";
import { resolve } from "node:path";

// Motion 导入时会缓存浏览器环境。临时 window 卸载后，这份缓存不能留给同进程的服务端渲染测试。
export function runDomFixture(name: string) {
    const result = Bun.spawnSync([process.execPath, "test", `./test/fixtures/${name}.harness.tsx`], {
        cwd: resolve(import.meta.dir, "../.."),
        timeout: 30000,
    });
    const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
    expect(result.exitCode, output).toBe(0);
    expect(output).toMatch(/\b[1-9]\d* pass\b/);
}
