import { defineCommand } from "citty";

export default defineCommand({
	meta: {
		name: "clock",
		description:
			"Move billing time forward for test customers and simulate M-PESA outcomes",
	},
	subCommands: {
		create: () => import("./create").then((m) => m.default),
		list: () => import("./list").then((m) => m.default),
		advance: () => import("./advance").then((m) => m.default),
		outcomes: () => import("./outcomes").then((m) => m.default),
		paybill: () => import("./paybill").then((m) => m.default),
		delete: () => import("./delete").then((m) => m.default),
	},
});
