import { resolvedIntentProvider } from "@/core/db/adapters/internal/responses/payment-intent-state";
import {
	attemptProviderMetadata,
	providerOfIntent,
	readIntentProviderState,
} from "@/core/payments/attempts/intent-provider-state";
import { ledgerNetwork } from "@/core/payments/ledger-network";
import type { InternalAdapter } from "@/core/types/context";

declare const db: InternalAdapter;
const provider = await providerOfIntent(db, "pi_pending");
const state = await readIntentProviderState(db, "pi_pending");

// @ts-expect-error An intent may be awaiting provider selection.
ledgerNetwork(provider);
// @ts-expect-error The latest state may still have no provider.
ledgerNetwork(state.provider);
// @ts-expect-error Historical metadata may have no provider.
ledgerNetwork(resolvedIntentProvider({}, undefined));
// @ts-expect-error Prompt metadata needs the attempt's provider.
attemptProviderMetadata({
	flow: "PUSH_PROMPT",
	raw: {},
	provider_reference: "reference",
});
