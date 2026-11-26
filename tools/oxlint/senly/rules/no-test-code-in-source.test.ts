import { RuleTester } from "oxlint/plugins-dev";

import { noTestCodeInSourceRule } from "./no-test-code-in-source.ts";

const tester = new RuleTester({
	languageOptions: { parserOptions: { lang: "ts" } },
});
const core = "packages/senly/src/payments/charge.ts";

tester.run("senly/no-test-code-in-source", noTestCodeInSourceRule, {
	valid: [
		{
			filename: core,
			code: 'import { ApiError } from "@senly/errors"; export const ok = true;',
		},
		{
			filename: "packages/senly/src/providers/daraja/twin.ts",
			code: 'import { createSimulatedDarajaClient } from "./simulator";',
		},
		{
			filename: "packages/senly/src/test-clocks/advance.ts",
			code: "export const advance = () => 1;",
		},
		{
			filename: core,
			code: 'import { helper } from "./tests-helper";',
		},
		{
			filename: "packages/senly/tests/payments/charge.test.ts",
			code: 'import { describe, expect, test } from "vitest"; import { createTestDarajaAdapter } from "@/test-support/daraja";',
		},
		{
			filename: "packages/senly/tests/support/testing/harness.ts",
			code: 'import { expect } from "bun:test";',
		},
	],
	invalid: [
		{
			filename: "packages/senly/src/payments/charge.test.ts",
			code: "export const x = 1;",
			errors: [{ messageId: "testFile" }],
		},
		{
			filename: "packages/senly/src/payments/charge.spec.ts",
			code: "export const x = 1;",
			errors: [{ messageId: "testFile" }],
		},
		{
			filename: "packages/senly/src/testing/harness.ts",
			code: "export const x = 1;",
			errors: [{ messageId: "testFolder" }],
		},
		{
			filename: "packages/senly/src/payments/testing/fake.ts",
			code: "export const x = 1;",
			errors: [{ messageId: "testFolder" }],
		},
		{
			filename: "packages/senly/src/payments/__tests__/helper.ts",
			code: "export const x = 1;",
			errors: [{ messageId: "testFolder" }],
		},
		{
			filename: core,
			code: 'import { describe, it } from "vitest";',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'import { expect } from "vitest/utils";',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'import { spyOn } from "@vitest/spy";',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'import { test } from "bun:test";',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'import { describe } from "node:test";',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'import { tap } from "node:test/reporters";',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'import { createTestDarajaAdapter } from "@/test-support/daraja";',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'import { createTestDarajaAdapter } from "../../tests/support/daraja";',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: "packages/senly/src/index.ts",
			code: 'import { helper } from "../tests/support/daraja";',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'export { expect } from "vitest";',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'const runner = await import("vitest");',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'type Mock = import("vitest").Mock;',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'import runner = require("bun:test");',
			errors: [{ messageId: "testImport" }],
		},
		{
			filename: core,
			code: 'const support = require("@/test-support/daraja");',
			errors: [{ messageId: "testImport" }],
		},
	],
});
