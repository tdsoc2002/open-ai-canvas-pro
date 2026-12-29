import { expect, test } from "bun:test";
import { resolve } from "node:path";

type DomFixtureOptions = { timeout: number; expectedPasses?: number; timezone?: string };

// Motion 导入时会缓存浏览器环境。临时 window 卸载后，这份缓存不能留给同进程的服务端渲染测试。
export async function runDomFixture(name: string, options?: DomFixtureOptions) {
    const args = [process.execPath, "test"];
    if (options) args.push("--timeout", "30000");
    const timeout = options?.timeout ?? 30000;
    const child = Bun.spawn([...args, `./test/fixtures/${name}.harness.tsx`], {
        cwd: resolve(import.meta.dir, "../.."),
        env: options?.timezone ? { ...process.env, TZ: options.timezone } : process.env,
        timeout,
        stdout: "pipe",
        stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const output = stdout + stderr;
    if (child.signalCode) throw new Error(`${name} 子进程收到 ${child.signalCode}（时限 ${timeout}ms）\n${output}`);
    expect(exitCode, output).toBe(0);
    expect(output).toContain("0 fail");
    const passed = Number(output.match(/\b(\d+) pass\b/)?.[1]);
    if (options?.expectedPasses !== undefined) expect(passed, output).toBe(options.expectedPasses);
    else expect(passed, output).toBeGreaterThan(0);
}

// 子进程总时限包含加载组件和运行全部用例，外层额外留出回收进程和读取诊断的时间。
export function testDomFixture(title: string, name: string, options: DomFixtureOptions) {
    test(title, () => runDomFixture(name, options), options.timeout + 5000);
}
