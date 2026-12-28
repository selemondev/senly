import { AsyncLocalStorage } from "node:async_hooks";

import type { ProviderRegistry } from "../payments/provider-registry";
import type { RedisClient } from "../types/redis";
import type { Catalog, EnvSnapshot } from "./types";

type ProviderScope = {
	readonly catalog: Catalog;
	readonly environment?: EnvSnapshot;
	readonly redis?: RedisClient;
};

export const providerScope = new AsyncLocalStorage<ProviderScope>();

const scopes = new WeakMap<ProviderRegistry, ProviderScope>();

export function bindProviderScope(
	owner: ProviderRegistry,
	scope: ProviderScope,
) {
	scopes.set(owner, scope);
}

export function withProviderScope<T>(
	owner: ProviderRegistry | undefined,
	fn: () => T,
): T {
	const scope = owner && scopes.get(owner);
	return scope ? providerScope.run(scope, fn) : fn();
}
