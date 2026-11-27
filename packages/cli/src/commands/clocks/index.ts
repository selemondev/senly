import { defineCommand } from "../../framework/command";

export default defineCommand({
	name: "clocks",
	summary: "Move test clock time forward and simulate payment outcomes",
	commands: {
		create: {
			summary: "Create a test clock",
			load: () => import("./create").then((m) => m.default),
		},
		list: {
			summary: "List test clocks",
			aliases: ["ls"],
			load: () => import("./list").then((m) => m.default),
		},
		inspect: {
			summary: "Show a test clock",
			load: () => import("./inspect").then((m) => m.default),
		},
		advance: {
			summary: "Advance a test clock",
			load: () => import("./advance").then((m) => m.default),
		},
		outcomes: {
			summary: "Queue payment, refund and payout outcomes",
			load: () => import("./outcomes").then((m) => m.default),
		},
		pay: {
			summary: "Simulate an inbound payment transfer on a test clock",
			load: () => import("./pay").then((m) => m.default),
		},
		delete: {
			summary: "Delete a test clock and its customers",
			aliases: ["rm"],
			load: () => import("./delete").then((m) => m.default),
		},
	},
});
