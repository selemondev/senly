import type { Currency, Money } from "@senly/shared";
import { expectTypeOf } from "vitest";

import type {
	ParsedSplitPayoutCallback,
	SplitPayoutTransport,
} from "../../src";

type Accepted = Extract<ParsedSplitPayoutCallback, { success: true }>;
type Shortfall = NonNullable<
	Awaited<ReturnType<SplitPayoutTransport["findBalanceShortfall"]>>
>;
type Balance = Parameters<SplitPayoutTransport["recordAccountFunds"]>[0];

expectTypeOf<Accepted>().toMatchTypeOf<{
	payment: Money<Currency> & { recipient: string };
	completedAt: number;
	transactionId: string;
}>();
expectTypeOf<Shortfall["available"]>().toEqualTypeOf<Money<Currency>>();
expectTypeOf<Balance>().toEqualTypeOf<Shortfall>();
expectTypeOf<ParsedSplitPayoutCallback>().not.toHaveProperty(
	"utilityAccountFunds",
);
