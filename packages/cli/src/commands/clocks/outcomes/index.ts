import { defineCommand } from "../../../framework/command";

export default defineCommand({
	name: "outcomes",
	summary: "Queue M-PESA payment, refund and payout outcomes",
	commands: {
		add: {
			summary: "Queue outcomes for the next payments, refunds or payouts",
			load: () => import("./add").then((m) => m.default),
		},
	},
});
