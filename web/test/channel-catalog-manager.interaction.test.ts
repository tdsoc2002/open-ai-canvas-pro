import { test } from "bun:test";
import { runDomFixture } from "./helpers/run-dom-fixture";

test("渠道与模型管理支持网站、密钥、读取和导入操作", () => runDomFixture("channel-catalog-manager.interaction"), 35000);
