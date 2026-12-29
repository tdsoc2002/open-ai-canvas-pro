import { testDomFixture } from "./helpers/run-dom-fixture";

// 隔离 React 首次导入时的 DOM 能力与 API spy，避免影响其他页面测试。
testDomFixture("短剧设定工作区、跨季关联和风格提示词通过真实组件交互回归", "drama-cast-workspace", { timeout: 120000, expectedPasses: 14 });
