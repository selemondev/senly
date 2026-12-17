import { SenlyError } from "@senly/errors";

import type { SenlyEndpointRegistry, SenlyWrappedEndpointTree } from "./types";

export class EndpointRegistry implements SenlyEndpointRegistry {
	readonly #endpoints = new Map<string, SenlyWrappedEndpointTree>();

	register(namespace: string, endpoints: SenlyWrappedEndpointTree): void {
		if (this.#endpoints.has(namespace)) {
			throw new SenlyError(
				`Plugin endpoint namespace '${namespace}' is already registered.`,
			);
		}

		this.#endpoints.set(namespace, endpoints);
	}

	get<T = SenlyWrappedEndpointTree>(namespace: string): T | null {
		// SAFETY: callers request the concrete endpoint tree type registered under `namespace`.
		const entry = this.#endpoints.get(namespace) as T | undefined;
		return entry ?? null;
	}

	require<T = SenlyWrappedEndpointTree>(namespace: string): T {
		const endpoints = this.get<T>(namespace);

		if (endpoints === null) {
			throw new SenlyError(
				`Required plugin endpoint namespace '${namespace}' is missing.`,
			);
		}

		return endpoints;
	}

	has(namespace: string): boolean {
		return this.#endpoints.has(namespace);
	}
}
