import { expectTypeOf } from "vitest";

import type {
	CallbackHandlers,
	CallbackRelayPolicies,
	CheckoutInput,
	CheckoutOptions,
	CollectPort,
	EnvironmentField,
	ObservePort,
	PaymentMethod,
	PaymentProvider,
	PromptSimulation,
	ProviderDefinition,
	ProviderErrors,
	RequiredOperations,
	ResolvedConfig,
	SendInput,
} from "../../src";
import {
	definePaymentMethod,
	definePaymentProvider,
	defineProviderError,
	env,
} from "../../src";
import type { AccountBalanceAccount } from "../../src/daraja/contracts";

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
