import { stateOfPaymentInstanceMode } from "@senly/machines";

import type { InternalAdapter } from "@/core/types/context";

import { providerNetworkPinKey } from "./account-match";
import type { InstanceMode } from "./types";

export const readStoredPins = async (
	store: Pick<InternalAdapter, "listProviderNetworkAccounts">,
): Promise<Readonly<Record<string, string>>> => {
	const pins: Record<string, string> = Object.create(null);
	for (const row of await store.listProviderNetworkAccounts()) {
		pins[providerNetworkPinKey(row.provider, row.network)] = row.account;
	}
	return Object.freeze(pins);
};

export const readStoredMode = async (
	store: Pick<InternalAdapter, "findPaymentInstanceState">,
): Promise<InstanceMode | null> => {
	const state = stateOfPaymentInstanceMode(
		await store.findPaymentInstanceState(),
	);
	return state === "unset" ? null : state;
};
