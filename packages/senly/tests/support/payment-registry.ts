import type {
	PaymentProviderAdapter,
	InboundRoute,
} from "@/core/payments/contract";
import type { ProviderRegistry } from "@/core/payments/provider-registry";

import { darajaRegistryFactory } from "./daraja";

export const createTestPaymentRegistry: () => ProviderRegistry =
	await darajaRegistryFactory();

export function routeProbe(
	method: InboundRoute["method"],
	path: string,
): PaymentProviderAdapter {
	const registry = createTestPaymentRegistry();
	try {
		const adapter = registry.adapter("daraja");
		const errors = registry.errorWording(adapter.id)?.errors;
		if (!errors) throw new Error("Missing provider error definitions");
		const fail = (): never => {
			throw new Error("Unexpected transport call in route probe");
		};
		const description = adapter.describe();
		return {
			id: adapter.id,
			errors,
			describe: () => ({ ...description, customerPayoutCurrency: "KES" }),
			check: fail,
			collect: {
				send: fail,
				query: fail,
				lookup: fail,
				prepare: fail,
				normalizePayer: fail,
			},
			inbound: {
				verify: fail,
				routes: { probe: { method, path, network: "mpesa", handle: fail } },
			},
		};
	} finally {
		registry.shutdown();
	}
}
