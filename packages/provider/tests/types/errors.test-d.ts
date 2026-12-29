import { defineProviderError } from "../../src";
import type { refuse } from "../../src/payments/binding";

const declined = {
	code: "declined",
	message: "Declined.",
	action: "Try again.",
} as const;
const busy = { code: "busy", message: "Busy.", action: "Wait." } as const;
const collect = { ...declined, match: { collect: [1, "002"] } } as const;

defineProviderError("shop", {
	collect,
	refund: { ...busy, match: { refund: [1], collect: ["001", 2] } },
});
declare const catalog: Record<string, typeof busy>;
defineProviderError("shop", catalog);

declare const dynamic: readonly ("1" | "2")[];
defineProviderError("shop", {
	collect,
	busy: { ...busy, match: { collect: dynamic } },
});

const collision = {
	collect,
	busy: { ...busy, match: { collect: [" 1 "] } },
} as const;
// @ts-expect-error One operation cannot map the same normalized result to two errors.
defineProviderError("shop", collision);
const duplicate = { busy: { ...busy, match: { payout: ["17", 17] } } } as const;
// @ts-expect-error A repeated alias conflicts even inside a single error.
defineProviderError("shop", duplicate);
// @ts-expect-error Two named errors cannot own one code.
defineProviderError("shop", { busy, other: busy });
const misspelled = {
	busy: { ...busy, match: { collect: [1], refnd: [2] } },
} as const;
// @ts-expect-error A known operation cannot cover up a typo in another operation.
defineProviderError("shop", misspelled);
// @ts-expect-error An operation needs a result code.
defineProviderError("shop", { busy: { ...busy, match: { collect: [] } } });
// @ts-expect-error Only a catalog registers matches.
defineProviderError(collect);

type RefusalCode = Parameters<typeof refuse>[0];
"PAYMENT_OPTION_UNAVAILABLE" satisfies RefusalCode;
// @ts-expect-error A built-in refusal must have a registered code.
"PAYMENT_OPTION_UNAVAILBLE" satisfies RefusalCode;
