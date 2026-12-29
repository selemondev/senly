import { createProviderRegistry, definePaymentProvider } from "@senly/provider";
import { createProviderSandbox } from "@senly/provider/testing";

const sandbox = createProviderSandbox({
	account: "shop",
	nextAction: { type: "redirect", url: "https://checkout.example/pay" },
});

const demo = definePaymentProvider({
	id: "demo",
	name: "Demo",
	version: 1,
	methods: {
		card: {
			name: "Card",
			type: "card",
			currencies: ["KES"],
			flow: "HOSTED",
		},
		mobile_money: {
			name: "Mobile money",
			type: "mobile_money",
			currencies: ["KES"],
			flow: "HOSTED",
		},
	},
	create() {
		return {
			account: sandbox.account,
			collect: {
				async send(input, signal) {
					const result = await sandbox.collect.send(input, signal);
					if (
						result.type !== "started" ||
						result.nextAction.type !== "redirect"
					)
						return result;
					const url = new URL(result.nextAction.url);
					for (const id of input.channel)
						url.searchParams.append("channel", id);
					return { ...result, nextAction: { type: "redirect", url: url.href } };
				},
				query: sandbox.collect.query,
			},
		};
	},
});

const registry = await createProviderRegistry({
	mode: "test",
	baseURL: "https://shop.example/api/billing",
	providers: {
		demo: demo({
			channel: ["card", "mobile_money"],
			checkout: { experience: "provider" },
		}),
	},
});

try {
	const { payments } = registry;
	const quote = {
		sessionId: "order-1",
		money: { amount: 150000, currency: "KES" },
	} as const;
	const [option] = payments.options(quote);
	if (!option) throw new Error("No payment option is available.");
	const plan = await payments.prepare({
		...quote,
		optionId: option.id,
		payer: { email: "customer@example.com" },
		reference: "order-1-attempt-1",
		idempotencyKey: "order-1-attempt-1",
	});
	if (plan.type !== "ready") throw new Error("The checkout is incomplete.");
	const signal = AbortSignal.timeout(5000);
	const result = await payments.collect(plan.attempt, signal);
	if (result.type !== "started" || result.nextAction.type !== "redirect")
		throw new Error("Missing checkout URL.");
	const checkout = new URL(result.nextAction.url);
	if (checkout.searchParams.getAll("channel").join(",") !== "card,mobile_money")
		throw new Error("Unexpected checkout channels.");

	sandbox.confirm(plan.attempt.reference, "txn-1", new Date());
	const status = await payments.query(
		{ ...plan.attempt, providerReference: result.providerReference },
		signal,
	);
	if (status.status !== "succeeded" || status.transactionId !== "txn-1")
		throw new Error("No verified receipt.");
} finally {
	await registry.shutdown();
}
