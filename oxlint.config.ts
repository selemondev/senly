import { defineConfig } from "oxlint";

// Ported from the retired biome.json configuration, plus the vendored
// anti-slop plugin (tools/oxlint/anti-slop, from dmmulroy/anti-slop).
export default defineConfig({
	ignorePatterns: [
		"**/dist/**",
		"**/coverage/**",
		"**/build/**",
		"**/.next/**",
		"**/.svelte-kit/**",
		"**/.contentlayer/**",
		"**/.turbo/**",
		"**/.nuxt/**",
		"**/.source/**",
		"**/routeTree.gen.ts",
		"**/.cache/**",
		"**/.tsc/**",
		"**/playwright-report/**",
		"tools/oxlint/anti-slop/**",
	],
	jsPlugins: [
		{ name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
		// @shadcn/lint: agent-first linter for the @senly/ui design system.
		// Registration only — no shadcn/* rules are enabled here. Configure
		// rules and read the rule list per shadcn-lint-report.md.
		"@shadcn/lint",
	],
	// @shadcn/lint component discovery for the shared UI package. Consumers
	// import it as `@senly/ui` / `@senly/ui/<component>`; this prefix lets
	// future shadcn/* rules recognize those imports. No rule is enabled by
	// this setting alone.
	settings: {
		shadcn: {
			ui: "@senly/ui",
		},
	},
	rules: {
		// anti-slop: reject low-evidence TypeScript patterns.
		//
		// Migration state: the evidence-hygiene rules marked "warn" flag 2,256
		// sites across the codebase (1,222 unannotated assertions alone). They
		// are active and visible, but advisory until each category is
		// refactored; the rest enforce as errors today.
		//
		// Cleared: `no-shape-in-symbol-names`, which now errors. The webhook
		// event-shape contract is exempted per-file at the bottom of this file;
		// every other site was renamed for its domain role.
		//
		// Mostly cleared: `no-unknown-parameters` 174 -> 58 and
		// `no-unknown-returns` 70 -> 33. Every caught throwable now uses the
		// rule's sanctioned `cause` name; the vendored rules learned two
		// exemptions they were missing (a boundary decoder that parses its own
		// parameter, and a `STRUCTURAL:` comment stating why a value has no
		// domain type), documented in tools/oxlint/anti-slop/LOCAL-PATCHES.md;
		// and the structural primitives and foreign-API views now carry that
		// comment. What remains is 40 findings in tests plus ~50 in source that
		// were deliberately left flagged because a real type IS available —
		// mostly React state updaters, URL-search coercions, and SQL literal
		// emitters that should take the schema package's own value unions.
		"anti-slop/no-array-filter-map": "error",
		"anti-slop/no-reduce-accumulator-copy": "error",
		"anti-slop/no-chained-type-assertions": "warn",
		"anti-slop/no-conditional-empty-object-spread": "warn",
		"anti-slop/no-known-value-widening": "warn",
		"anti-slop/no-module-mocking": "error",
		"anti-slop/no-object-parameters": "error",
		"anti-slop/no-reflect-apply": "error",
		"anti-slop/no-reflect-get": "error",
		"anti-slop/no-runtime-typeof": "warn",
		"anti-slop/no-shape-in-symbol-names": "error",
		"anti-slop/no-unknown-parameters": "warn",
		"anti-slop/no-unknown-returns": "warn",
		"anti-slop/no-unknown-type-aliases": "error",
		"anti-slop/no-unsafe-dictionary-type": "warn",
		"anti-slop/no-widen-then-assert": "error",
		"anti-slop/require-safety-comment-for-type-assertion": "warn",

		// Ported biome style rules.
		"typescript/consistent-type-imports": [
			"error",
			{ fixStyle: "separate-type-imports" },
		],
		"unicorn/prefer-node-protocol": "error",
		"eslint/prefer-const": "error",

		// Ported biome suspicious rules.
		"eslint/no-dupe-keys": "error",
		"typescript/ban-ts-comment": "error",
		"eslint/no-debugger": "error",

		// Ported biome performance/complexity rules.
		"unicorn/no-...": undefined,
		"unicorn/prefer-date-now": "error",
		"unicorn/no-useless-switch-case": "error",
		"typescript/no-unnecessary-type-constraint": "error",

		// Ported biome correctness rules.
		"typescript/no-unused-vars": "warn",
	},
	overrides: [
		{
			// The Buffer restriction applies to shipped source, not tests.
			files: ["packages/**/src/**/*.ts", "packages/**/src/**/*.tsx"],
			plugins: ["eslint", "typescript"],
			rules: {
				"eslint/no-restricted-globals": [
					"error",
					{
						Buffer: "Buffer is deprecated. Use `Uint8Array` instead.",
					},
				],
				"typescript/no-restricted-types": [
					"error",
					{
						types: {
							Buffer: {
								message: "Buffer is deprecated. Use `Uint8Array` instead.",
							},
						},
					},
				],
			},
		},
		{
			files: [
				"**/*.test.ts",
				"**/*.test.tsx",
				"**/*.spec.ts",
				"**/tests/**",
				"**/__tests__/**",
			],
			rules: {
				"eslint/no-restricted-globals": "off",
				"typescript/no-restricted-types": "off",
				"typescript/no-unused-vars": "off",
			},
		},
		{
			// `event_shape` is the wire field, the Postgres column and the
			// `webhook_event_shape` enum; `WebhookEventShape` is the exported
			// constant callers switch on. "Shape" is the domain word here — it
			// names which payload a subscriber receives (snapshot or thin), the
			// way Stripe's thin events do — so `no-shape-in-symbol-names` cannot
			// be satisfied without a breaking API change and a migration.
			files: [
				"packages/shared/src/constants.ts",
				"packages/shared/tests/constants.test.ts",
				"packages/senly/src/api/routes/webhooks/index.ts",
				"packages/senly/src/db/adapters/internal-adapter.ts",
				"packages/senly/src/db/get-tables.ts",
				"packages/senly/src/schema-registry/versions/*/tables/webhook-endpoints.ts",
				"packages/senly/src/schemas/versions/*/api/webHook.schema.ts",
				"packages/senly/tests/schemas/versions/*/api/webhook.schema.test.ts",
				"apps/studio-fixture/src/seed.ts",
				"packages/studio/src/lanes/domain/contract.ts",
				"packages/studio/src/lanes/domain/read.ts",
			],
			rules: {
				"anti-slop/no-shape-in-symbol-names": "off",
			},
		},
	],
});
