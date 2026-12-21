import { test } from "bun:test";
import { runDomFixture } from "./helpers/run-dom-fixture";

test("姿势库体系管理支持折叠、滚动和操作", () => runDomFixture("admin-pose-library-systems"), 35000);
