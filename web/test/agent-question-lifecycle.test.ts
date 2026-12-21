import { test } from "bun:test";
import { runDomFixture } from "./helpers/run-dom-fixture";

test("Agent 提问支持表单切换、逐题导航、校验和提交", () => runDomFixture("agent-question-lifecycle"), 35000);
