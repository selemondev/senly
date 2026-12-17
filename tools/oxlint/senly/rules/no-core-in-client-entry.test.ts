import { RuleTester } from "oxlint/plugins-dev";

import { noCoreInClientEntryRule } from "./no-core-in-client-entry.ts";

const tester = new RuleTester({
	languageOptions: { parserOptions: { lang: "ts" } },
});

tester.run("senly/no-core-in-client-entry", noCoreInClientEntryRule, {
	valid: [
		{
			filename: "packages/react/src/index.ts",
			code: 'export * from "./components/checkout";',
		},
		{
			filename: "packages/react/src/components/checkout.tsx",
			code: 'import { CHECKOUT_DEFAULTS } from "@senly/billing-core"; export const label = CHECKOUT_DEFAULTS.payLabel;',
		},
		{
			filename: "packages/vue/src/index.ts",
			code: 'import { createCheckoutClient } from "@senly/billing-core"; export { createCheckoutClient };',
		},
		{
			filename: "packages/svelte/src/index.ts",
			code: 'export * from "./components/checkout/index.js";',
		},
		{
			filename: "packages/billing-core/src/index.ts",
			code: 'export { check } from "@senly/shared";',
		},
		{
			filename: "packages/ui/src/select.ts",
			code: 'export * from "./components/select";',
		},
		{
			filename: "packages/billing-core/src/checkout.ts",
			code: 'import { helper } from "@senly/core-utils"; export const x = helper;',
		},
		{
			filename: "packages/react/src/server.ts",
			code: 'import { createSenly } from "@senly/core"; export { createSenly };',
		},
		{
			filename: "packages/react/src/server/session.ts",
			code: 'import type { SenlyInstance } from "@senly/core"; export type Instance = SenlyInstance;',
		},
		{
			filename: "packages/react/tests/checkout.test.ts",
			code: 'import { createSenly } from "@senly/core"; export { createSenly };',
		},
		{
			filename: "apps/docs/src/pages/checkout.tsx",
			code: 'import { createSenly } from "@senly/core"; export { createSenly };',
		},
	],
	invalid: [
		{
			filename: "packages/react/src/index.ts",
			code: 'import { createSenly } from "@senly/core";',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/react/src/components/checkout.tsx",
			code: 'import type { SenlyInstance } from "@senly/core";',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/vue/src/index.ts",
			code: 'export { createSenly } from "@senly/core";',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/vue/src/components/checkout/types.ts",
			code: 'import { verifyWebhook } from "@senly/core/webhooks";',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/svelte/src/index.ts",
			code: 'export * from "@senly/core";',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/svelte/src/components/checkout/types.ts",
			code: 'type Core = import("@senly/core").SenlyInstance;',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/billing-core/src/index.ts",
			code: 'const core = await import("@senly/core");',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/billing-core/src/checkout.ts",
			code: 'const core = require("@senly/core");',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/billing-core/src/checkout-client.ts",
			code: 'import core = require("@senly/core/client");',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/react/src/components/checkout.tsx",
			code: 'import { createSenly } from "../../../senly/src/index";',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/billing-core/src/checkout.ts",
			code: 'import { createSenly } from "../../senly/src/index";',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/ui/src/components/select.tsx",
			code: 'import { createSenly } from "@senly/core";',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/ui/src/index.ts",
			code: 'import type { SenlyInstance } from "@senly/core";',
			errors: [{ messageId: "coreImport" }],
		},
		{
			filename: "packages/ui/src/components/select.tsx",
			code: 'import { createSenly } from "../../../senly/src/index";',
			errors: [{ messageId: "coreImport" }],
		},
	],
});
