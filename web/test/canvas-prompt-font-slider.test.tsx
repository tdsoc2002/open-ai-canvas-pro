import { testDomFixture } from "./helpers/run-dom-fixture";

testDomFixture("font slider isolates browser storage and respects the configured size limit", "canvas-prompt-font-slider", { timeout: 60000, expectedPasses: 1 });
