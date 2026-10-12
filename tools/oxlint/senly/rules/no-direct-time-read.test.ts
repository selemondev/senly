import { RuleTester } from "oxlint/plugins-dev";

import { noDirectTimeReadRule } from "./no-direct-time-read.ts";

const tester = new RuleTester({
	languageOptions: { parserOptions: { lang: "ts" } },
});
const error = { messageId: "directTimeRead" };

tester.run("senly/no-direct-time-read", noDirectTimeReadRule, {
	valid: [
		"const at = new Date(0);",
		"const at = new Date(seconds * 1000);",
		"const at = new Date('2030-01-31T00:00:00Z');",
		"const ms = performance.now();",
		"const at = clock.now();",
		"const at = realClock.now();",
		"class Date {} const at = new Date();",
		"function f(Date: { now(): number }) { return Date.now(); }",
	],
	invalid: [
		{ code: "const at = new Date();", errors: [error] },
		{ code: "const at = new Date;", errors: [error] },
		{ code: "const ms = Date.now();", errors: [error] },
		{ code: "const ms = Date['now']();", errors: [error] },
		{ code: "const at = new Date(Date.now() + 1000);", errors: [error] },
	],
});
