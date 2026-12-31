import { vi } from "vitest";

import { buildProviderCatalog } from "@/core/providers/catalog";
import type { ConfiguredProviders } from "@/core/providers/configured";
import { providerScope } from "@/core/providers/scope";
import type { EnvSnapshot } from "@/core/providers/types";

// Unit fixtures without a running app span separate beforeEach and test callbacks.
// Real requests and workers always take precedence over these test-only defaults.
const current = providerScope.getStore.bind(providerScope);
type Scope = NonNullable<ReturnType<typeof current>>;
const fixtures = new Set<Scope>();

function fixture(scope: Scope) {
	fixtures.add(scope);
	const spy = vi
		.spyOn(providerScope, "getStore")
		.mockImplementation(() => current() ?? Array.from(fixtures).at(-1));
	return () => {
		fixtures.delete(scope);
		if (!fixtures.size) spy.mockRestore();
	};
}

export function installCatalog(input: ConfiguredProviders) {
	const catalog = buildProviderCatalog(input);
	return Object.assign(fixture({ catalog }), { catalog });
}

export function installProviderEnvironment(environment: EnvSnapshot) {
	return fixture({ catalog: [], environment });
}
