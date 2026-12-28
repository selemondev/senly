import type {
	CheckoutExperience,
	PaymentMethod,
	definePaymentProvider,
} from "../../src";

type Method<Flow extends PaymentMethod["flow"]> = PaymentMethod & {
	flow: Flow;
};
type Catalog = {
	card: Method<"HOSTED">;
	wallet: Method<"POPUP">;
	phone: Method<"PUSH_PROMPT">;
	wire: Method<"PAYER_TRANSFER">;
};
declare const demo: ReturnType<typeof definePaymentProvider<"demo", Catalog>>;
declare const direct: ReturnType<
	typeof definePaymentProvider<"direct", Pick<Catalog, "phone" | "wire">>
>;
declare const channel: readonly ("card" | "wallet")[];
declare const experience: CheckoutExperience;
const checkout = { experience: "provider" } as const;

demo({ channel, checkout });
demo({ channel: "wallet", checkout: { experience } });
direct({ channel: ["phone", "wire"] });
// @ts-expect-error Provider checkout cannot start a phone prompt.
demo({ channel: "phone", checkout });
// @ts-expect-error An explicit selection must consist entirely of checkout channels.
demo({ channel: ["card", "wire"], checkout });
// @ts-expect-error No hosted or popup channel is available for automatic selection.
direct({ checkout });
// @ts-expect-error A dynamic experience can select provider checkout.
demo({ channel: "wire", checkout: { experience } });
