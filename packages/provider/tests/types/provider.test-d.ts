import type { Currency, Money } from "@senly/shared";
import { expectTypeOf } from "vitest";

import type {
	CallbackHandlers,
	CallbackRelayPolicies,
	CheckoutExperience,
	CheckoutInput,
	CheckoutOptions,
	CollectPort,
	EnvironmentField,
	ObservePort,
	ParsedSplitPayoutCallback,
	PaymentMethod,
	PaymentProvider,
	PromptSimulation,
	ProviderDefinition,
	ProviderErrors,
	RequiredOperations,
	ResolvedConfig,
	SendInput,
	SplitPayoutTransport,
} from "../../src";
import {
	definePaymentMethod,
	definePaymentProvider,
	defineProviderError,
	env,
} from "../../src";
import type { AccountBalanceAccount } from "../../src/daraja/api/contracts";
import type { refuse } from "../../src/payments/binding";

const fields = {
	apiKey: env.secret("API_KEY"),
	account: env.required("ACCOUNT"),
	region: env.optional("REGION"),
};
expectTypeOf<ResolvedConfig<typeof fields>>().toEqualTypeOf<{
	readonly apiKey: string;
	readonly account: string;
	readonly region: string | undefined;
}>();
expectTypeOf<
	ResolvedConfig<{ region: EnvironmentField }>["region"]
>().toEqualTypeOf<string | undefined>();

type Catalog = {
	card: { type: "card"; name: "Card"; currencies: ["USD"]; flow: "HOSTED" };
	bank: {
		type: "bank_transfer";
		name: "Bank";
		currencies: ["KES"];
		flow: "PAYER_TRANSFER";
	};
};
type Factory = ReturnType<typeof definePaymentProvider<"demo", Catalog>>;
type Options = NonNullable<Parameters<Factory>[0]>;
type DefaultOptions = Extract<
	Options,
	{ checkout?: CheckoutOptions<"default"> }
>;
expectTypeOf<DefaultOptions["channel"]>().toEqualTypeOf<
	"card" | "bank" | readonly ("card" | "bank")[] | undefined
>();
expectTypeOf<Options>().not.toHaveProperty("methods");
type Context = Parameters<
	ProviderDefinition<"demo", Catalog, {}, {}>["create"]
>[0];
expectTypeOf<Context["channel"]>().toEqualTypeOf<
	readonly ("card" | "bank")[]
>();
declare const demo: Factory;
const defaultCheckout = demo({ channel: "card" });
const hostedCheckout = demo({ checkout: { experience: "provider" } });
expectTypeOf(defaultCheckout.checkout.experience).toEqualTypeOf<"default">();
expectTypeOf(hostedCheckout.checkout.experience).toEqualTypeOf<"provider">();
type Default = Awaited<ReturnType<typeof defaultCheckout.connect>>;
type Hosted = Awaited<ReturnType<typeof hostedCheckout.connect>>;
expectTypeOf<
	Parameters<NonNullable<Default["collect"]>["send"]>[0]
>().toEqualTypeOf<SendInput>();
expectTypeOf<
	Parameters<NonNullable<Hosted["collect"]>["send"]>[0]
>().toEqualTypeOf<CheckoutInput>();
type Methods = RequiredOperations<Catalog>;
expectTypeOf<Methods["collect"]>().toEqualTypeOf<CollectPort<"card">>();
expectTypeOf<Methods["observe"]>().toEqualTypeOf<ObservePort<"bank">>();

type Method<Flow extends PaymentMethod["flow"]> = PaymentMethod & {
	flow: Flow;
};
type CheckoutCatalog = {
	card: Method<"HOSTED">;
	wallet: Method<"POPUP">;
	phone: Method<"PUSH_PROMPT">;
	wire: Method<"PAYER_TRANSFER">;
};
declare const checkoutProvider: ReturnType<
	typeof definePaymentProvider<"demo", CheckoutCatalog>
>;
declare const direct: ReturnType<
	typeof definePaymentProvider<
		"direct",
		Pick<CheckoutCatalog, "phone" | "wire">
	>
>;
declare const channel: readonly ("card" | "wallet")[];
declare const experience: CheckoutExperience;
const checkout = { experience: "provider" } as const;

checkoutProvider({ channel, checkout });
checkoutProvider({ channel: "wallet", checkout: { experience } });
direct({ channel: ["phone", "wire"] });
// @ts-expect-error Provider checkout cannot start a phone prompt.
checkoutProvider({ channel: "phone", checkout });
// @ts-expect-error An explicit selection must consist entirely of checkout channels.
checkoutProvider({ channel: ["card", "wire"], checkout });
// @ts-expect-error No hosted or popup channel is available for automatic selection.
direct({ checkout });
// @ts-expect-error A dynamic experience can select provider checkout.
checkoutProvider({ channel: "wire", checkout: { experience } });

type Handlers = CallbackHandlers<{
	event: { method: "POST"; path: "/event"; type: "event" };
	back: { method: "GET"; path: "/back"; type: "return" };
}>;
expectTypeOf<Handlers["event"]["verify"]>().toBeFunction();
expectTypeOf<Handlers["back"]["verify"]>().toBeUndefined();

const errors = defineProviderError("demo", {
	declined: {
		code: "declined",
		type: "PAYMENT_ERROR",
		agent: { retry: "none", needs_customer: false, instruction: "Stop." },
		url: "https://example.com/errors/declined",
		message: "Payment declined.",
		action: "customer",
		match: { collect: ["DECLINED"] },
	},
});
const declined = errors.declined({ message: "Card declined." });
expectTypeOf(declined.code).toEqualTypeOf<"declined">();
expectTypeOf(declined.action).toEqualTypeOf<"customer">();
expectTypeOf(declined.providerId).toEqualTypeOf<"demo">();
expectTypeOf(declined.type).toEqualTypeOf<"PAYMENT_ERROR">();
expectTypeOf(declined.agent.retry).toEqualTypeOf<"none">();
expectTypeOf(
	declined.url,
).toEqualTypeOf<"https://example.com/errors/declined">();
expectTypeOf(errors).toExtend<ProviderErrors<"demo">>();
expectTypeOf(errors).not.toExtend<ProviderErrors<"another">>();

const declineDefinition = {
	code: "declined",
	message: "Declined.",
	action: "Try again.",
} as const;
const busy = { code: "busy", message: "Busy.", action: "Wait." } as const;
const collect = {
	...declineDefinition,
	match: { collect: [1, "002"] },
} as const;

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

declare const registered: PaymentProvider;
const withKey = { ...registered, apiKey: "inline" };
// @ts-expect-error Credentials belong in env.secret descriptors.
const invalidRegistration: PaymentProvider = withKey;
void invalidRegistration;

// @ts-expect-error Balance amounts must use a registered currency.
"ZZZ" satisfies AccountBalanceAccount["currency"];

type Connection = Awaited<ReturnType<PaymentProvider["connect"]>>;
type Verified = NonNullable<
	Awaited<ReturnType<NonNullable<Connection["verifyTransfer"]>>>
>;
expectTypeOf<Verified["trust"]>().toEqualTypeOf<"final">();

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

type Simulated<Flow extends PaymentMethod["flow"]> = {
	flow: Flow;
	name: "Example";
	type: "mobile_money";
	currencies: ["KES"];
	simulation: PromptSimulation;
};
expectTypeOf<Simulated<"PUSH_PROMPT">>().toExtend<PaymentMethod>();
expectTypeOf<Simulated<"HOSTED">>().not.toExtend<PaymentMethod>();
expectTypeOf<Simulated<"POPUP">>().not.toExtend<PaymentMethod>();
expectTypeOf<Simulated<"PAYER_TRANSFER">>().not.toExtend<PaymentMethod>();

type Policies = CallbackRelayPolicies<{
	event: { type: "event"; method: "POST"; path: "/event" };
	decision: { type: "validation"; method: "POST"; path: "/decision" };
	back: { type: "return"; method: "GET"; path: "/back" };
}>;
type Queue = {
	delivery: "queue";
	allowedIps: ["192.0.2.1"];
	responseBody: "ok";
};
expectTypeOf<Queue>().toExtend<Policies["event"]>();
expectTypeOf<Queue>().not.toExtend<Policies["decision"]>();
expectTypeOf<Queue>().not.toExtend<Policies["back"]>();
expectTypeOf<Omit<Queue, "allowedIps">>().not.toExtend<Policies["event"]>();

const supportedPrompt = {
	name: "Phone",
	type: "mobile_money",
	flow: "PUSH_PROMPT",
	currencies: ["KES", "UGX"],
} as const;
const confirmed = definePaymentMethod({
	...supportedPrompt,
	confirmationCurrency: "UGX",
});
expectTypeOf(confirmed.confirmationCurrency).toEqualTypeOf<"UGX">();
// @ts-expect-error This prompt does not support USD.
definePaymentMethod({ ...supportedPrompt, confirmationCurrency: "USD" });
// @ts-expect-error Hosted methods cannot confirm by phone.
definePaymentMethod({ ...confirmed, flow: "HOSTED" });
// @ts-expect-error Popup methods cannot confirm by phone.
definePaymentMethod({ ...confirmed, flow: "POPUP" });
// @ts-expect-error Transfers cannot confirm by phone.
definePaymentMethod({ ...confirmed, flow: "PAYER_TRANSFER" });

definePaymentProvider({
	id: "demo",
	name: "Demo",
	version: 1,
	methods: {
		// @ts-expect-error Inline methods must also declare a supported confirmation currency.
		phone: { ...supportedPrompt, confirmationCurrency: "USD" },
	},
	create() {
		throw new Error();
	},
});
