import { defineCommand } from "../../../framework/command";

export default defineCommand({
	name: "outcomes",
	summary: "Queue M-PESA payment outcomes",
	commands: {
		add: {
			summary: "Queue outcomes for the next payments or refunds",
			load: () => import("./add").then((m) => m.default),
		},
	},
});
