import { RuleTester } from "oxlint/plugins-dev";

import { createProviderImportBoundaryRule } from "./provider-import-boundary.ts";

const tester = new RuleTester({
	languageOptions: { parserOptions: { lang: "ts" } },
});
const rule = createProviderImportBoundaryRule(
	new Map([
		["payments/legacy.ts", new Set(["providers/daraja/settings"])],
		["payments/typed.ts", new Set(["type:providers/daraja/types"])],
		["providers/daraja/legacy.ts", new Set(["db/utils"])],
	]),
);
const core = "packages/senly/src/payments/charge.ts";
const typed = "packages/senly/src/payments/typed.ts";
const daraja = "packages/senly/src/providers/daraja/client.ts";

tester.run("senly/provider-import-boundary", rule, {
	valid: [
		{
			filename: "packages/senly/src/context/init.ts",
			code: 'import { darajaOptions } from "../providers/daraja/settings";',
		},
		{
			filename: "packages/senly/src/context/init.ts",
			code: 'const daraja = await import("../providers/daraja");',
		},
		{
			filename: "packages/senly/src/index.ts",
			code: 'export { darajaOptions } from "./providers/daraja/settings";',
		},
		{
			filename: core,
			code: 'import { describeProviders } from "@/core/providers/catalog";',
		},
		{
			filename: core,
			code: 'import type { ProvidersReport } from "../providers/types";',
		},
		{
			filename: core,
			code: 'import { inspectProviders } from "@senly/core";',
		},
		{
			filename: core,
			code: "const catalog = await import(`../providers/catalog`);",
		},
		{
			filename: core,
			code: "const daraja = await import(`../providers/${name}/index`);",
		},
		{
			filename: core,
			code: 'import catalog = require("../providers/catalog");',
		},
		{
			filename: "packages/senly/src/payments/legacy.ts",
			code: 'import { darajaSettings } from "@/core/providers/daraja/settings";',
		},
		{
			filename: "packages/senly/src/payments/legacy.ts",
			code: 'import type { DarajaOptions } from "@/core/providers/daraja/settings";',
		},
		{
			filename: typed,
			code: 'import type { DarajaClient } from "@/core/providers/daraja/types";',
		},
		{
			filename: typed,
			code: 'export type { DarajaClient } from "../providers/daraja/types.ts";',
		},
		{
			filename: typed,
			code: 'type Client = import("@/core/providers/daraja/types").DarajaClient;',
		},
		{
			filename: daraja,
			code: 'import { DARAJA_CALL_TIMEOUT_MS } from "./constant";',
		},
		{
			filename: daraja,
			code: 'import { ProviderUnavailableError } from "@/core/errors";',
		},
		{
			filename: "packages/senly/src/providers/daraja/legacy.ts",
			code: 'import { withTransaction } from "../../db/utils";',
		},
		{
			filename: "packages/senly/tests/payments/charge.test.ts",
			code: 'import { darajaSettings } from "@/core/providers/daraja/settings";',
		},
	],
	invalid: [
		{
			filename: core,
			code: 'import { darajaSettings } from "@/core/providers/daraja/settings";',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: core,
			code: 'import type { DarajaClient } from "../providers/daraja/types";',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: core,
			code: 'import { requireDarajaAdapter } from "@/core/providers/daraja";',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: core,
			code: 'export * from "../providers/daraja/index.ts";',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: core,
			code: 'const { twin } = await import("@/core/providers/daraja/twin");',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: core,
			code: "const { twin } = await import(`@/core/providers/daraja/twin`);",
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: core,
			code: 'import settings = require("@/core/providers/daraja/settings");',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: core,
			code: 'import { registerPaybillUrls } from "@senly/core/daraja";',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: core,
			code: 'type Client = import("@/core/providers/daraja/types").DarajaClient;',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: "packages/senly/src/providers/catalog.ts",
			code: 'import type { DarajaOptions } from "./daraja/settings";',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: "packages/senly/src/providers/load.ts",
			code: 'import { createDarajaAdapter } from "./daraja";',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: "packages/senly/src/payments/legacy.ts",
			code: 'import { DARAJA_CALL_TIMEOUT_MS } from "@/core/providers/daraja/constant";',
			errors: [{ messageId: "providerImport" }],
		},
		{
			filename: typed,
			code: 'import { DarajaClient } from "@/core/providers/daraja/types";',
			errors: [{ messageId: "runtimeImport" }],
		},
		{
			filename: typed,
			code: 'export { DarajaClient } from "../providers/daraja/types";',
			errors: [{ messageId: "runtimeImport" }],
		},
		{
			filename: daraja,
			code: 'import { stripeClient } from "../stripe/client";',
			errors: [{ messageId: "crossProvider" }],
		},
		{
			filename: daraja,
			code: 'import { withTransaction } from "@/core/db/utils";',
			errors: [{ messageId: "providerInfrastructure" }],
		},
		{
			filename: daraja,
			code: 'import { enqueue } from "../../queue/queues/jobs";',
			errors: [{ messageId: "providerInfrastructure" }],
		},
		{
			filename: daraja,
			code: 'import { postEntry } from "@/core/ledger";',
			errors: [{ messageId: "providerInfrastructure" }],
		},
	],
});
