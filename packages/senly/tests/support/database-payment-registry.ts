import { daraja } from "@senly/provider/daraja";
import { evm } from "@senly/provider/evm";
import { solana } from "@senly/provider/solana";
import { tron } from "@senly/provider/tron";

import { ProviderRegistry } from "@/core/payments/provider-registry";
import { buildProviderCatalog } from "@/core/providers/catalog";

export function databasePaymentRegistry(darajaId = "DARAJA") {
	const catalog = buildProviderCatalog({
		mode: "test",
		providers: { [darajaId]: daraja() },
		transfers: [evm(), solana(), tron()],
	});
	const registry = new ProviderRegistry(null, {}, undefined, catalog);
	return () => registry;
}
