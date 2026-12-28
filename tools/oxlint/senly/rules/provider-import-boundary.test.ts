import { RuleTester } from "oxlint/plugins-dev";

import { providerImportBoundaryRule } from "./provider-import-boundary.ts";

const tester = new RuleTester({
	languageOptions: { parserOptions: { lang: "ts" } },
});
const core = "packages/senly/src/payments/charge.ts";

tester.run("senly/provider-import-boundary", providerImportBoundaryRule, {
	valid: [
		{
			filename: core,
			code: 'import { createProviderRegistry } from "@senly/provider";',
		},
		{
			filename: core,
			code: 'export type { Catalog } from "@senly/provider/transfer-contract";',
		},
		{
			filename: core,
			code: 'import { format } from "@senly/provider/client";',
		},
		{ filename: core, code: 'import { inspectProviders } from "@senly/core";' },
		{
			filename: core,
			code: 'const catalog = await import("../providers/catalog");',
		},
		{
			filename: core,
			code: 'import type { ProvidersReport } from "@/core/providers/types";',
		},
		{ filename: core, code: 'const queue = await importPeer("bullmq");' },
		{
			filename: "packages/senly/tests/checkout.test.ts",
			code: 'import { demo } from "@senly/provider/demo";',
		},
		{
			filename: "apps/example/src/index.ts",
			code: 'const provider = await import("@senly/provider/sample");',
		},
	],
	invalid: [
		...[
			'import { demo } from "@senly/provider/demo";',
			'import type { Definition } from "@senly/provider/daraja/protocol";',
			'export type { Settings } from "@senly/provider/paystack";',
			'export * from "@senly/provider/client/nested";',
			'type Client = import("@senly/provider/next-provider").Client;',
			'import settings = require("@senly/provider/example");',
			'const example = require("@senly/provider/example");',
			'const example = importPeer("@senly/provider/example");',
			'const example = import("@senly/provider/example");',
			"const example = import(`@senly/provider/${name}`);",
			'const example = import("@senly/provider/" + name);',
			"const example = import(name);",
			'export * from "../providers/daraja/index.ts";',
			'import type { Client } from "@/core/providers/daraja/types";',
			"const example = import(`../providers/${name}/index`);",
			'import { demo } from "../../../provider/src/demo";',
			'import { register } from "@senly/core/daraja";',
		].map((code) => ({
			filename: core,
			code,
			errors: [{ messageId: "providerImport" }],
		})),
		...["context/init.ts", "index.ts", "api/middlewares/rate-limit.ts"].map(
			(file) => ({
				filename: "packages/senly/src/" + file,
				code: 'import type { Provider } from "@/core/providers/daraja/simulator/deliver";',
				errors: [{ messageId: "providerImport" }],
			}),
		),
		{
			filename: "packages/senly/src/index.ts",
			code: 'export { daraja } from "@senly/provider/daraja";',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: "packages/senly/src/context/init.ts",
			code: 'const demo = await import("@senly/provider/demo");',
			errors: [{ messageId: "providerImport" }],
		},
	],
});
