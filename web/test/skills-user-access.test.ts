import { test } from "bun:test";
import { runDomFixture } from "./helpers/run-dom-fixture";

test("技能页支持访问控制、分页和技能切换", () => runDomFixture("skills-user-access"), 35000);
