import { resolve } from "node:path";

import { expect, it } from "vitest";

const packageRoot = resolve(__dirname, "../..");

const BROWSER_PACKAGES = new Set([
	"zod",
	"@senly/errors",
	"@senly/errors/types",
	"@senly/machines",
	"@senly/shared",
	"@senly/webhooks",
]);

it("bundles the @senly/core/schemas browser entry with no server module", async () => {
	const result = await Bun.build({
		entrypoints: [resolve(packageRoot, "src/schemas/index.ts")],
		root: resolve(packageRoot, "src"),
		target: "browser",
		format: "esm",
		packages: "external",
		metafile: true,
	});
	expect(result.success, result.logs.join("\n")).toBe(true);

	const external = new Set<string>();
	const local: string[] = [];
	for (const [path, input] of Object.entries(result.metafile?.inputs ?? {})) {
		local.push(path);
		for (const imported of input.imports) {
			if (imported.external) external.add(imported.path);
		}
	}

	expect(
		[...external].filter((specifier) => !BROWSER_PACKAGES.has(specifier)),
	).toEqual([]);
	expect(
		local.filter((path) =>
			/src\/(api|idempotency|queue|security|providers\/daraja\/(?!provider-id))/.test(
				path,
			),
		),
	).toEqual([]);
}, 60_000);

it("publishes the first catalog provider in the schemas", async () => {
	const { PROVIDER_CATALOG } = await import("@/core/providers/catalog");
	const { PUBLISHED_PROVIDER } =
		await import("@/core/schemas/versions/2026-11-26/api/published-provider");
	expect(PUBLISHED_PROVIDER).toBe(PROVIDER_CATALOG[0]?.adapterId);
});
