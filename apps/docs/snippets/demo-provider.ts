import {
	defineEnv,
	definePaymentMethod,
	definePaymentProvider,
	env,
	type ProviderOperations,
} from "@senlys/provider";
import { createProviderSandbox } from "@senlys/provider/testing";

import { routes, webhooks } from "./demo-webhook";

const card = definePaymentMethod({
	name: "Card",
	type: "card",
	flow: "HOSTED",
	currencies: ["KES"],
});

export function createDemo(
	transfers: Pick<ProviderOperations, "refund" | "payout"> = {},
) {
	const sandbox = createProviderSandbox({
		account: "shop_test",
		nextAction: { type: "redirect", url: "https://checkout.example/pay" },
	});

	const demo = definePaymentProvider({
		id: "demo",
		name: "Demo",
		version: 1,
		methods: { card },
		config: defineEnv({
			account: env.required("DEMO_ACCOUNT_ID"),
			secret: env.secret("DEMO_WEBHOOK_SECRET"),
		}),
		receivingAccount: (config) => config.account,
		callbacks: routes,
		create({ config, mode }) {
			if (mode !== "test" || config.account !== sandbox.account)
				throw new Error("Use shop_test in test mode.");
			return {
				collect: {
					async send(input, signal) {
						return sandbox.collect.send(input, signal);
					},
					async query(input, signal) {
						return sandbox.collect.query(input, signal);
					},
				},
				refund: transfers.refund,
				payout: transfers.payout,
				callbacks: webhooks(config.secret),
			};
		},
	});
	return { demo, sandbox };
}
