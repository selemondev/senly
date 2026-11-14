import { defineCommand } from "../../framework/command";

export default defineCommand({
	name: "clock",
	summary: "Move test clock time forward and simulate M-PESA outcomes",
	commands: {
		create: {
			summary: "Create a test clock",
			load: () => import("./create").then((m) => m.default),
		},
		list: {
			summary: "List test clocks",
			load: () => import("./list").then((m) => m.default),
		},
		advance: {
			summary: "Advance a test clock",
			load: () => import("./advance").then((m) => m.default),
		},
		outcomes: {
			summary: "Queue M-PESA payment outcomes",
			load: () => import("./outcomes").then((m) => m.default),
		},
		paybill: {
			summary: "Pay the open bill of a test clock customer",
			load: () => import("./paybill").then((m) => m.default),
		},
		delete: {
			summary: "Delete a test clock and its customers",
			load: () => import("./delete").then((m) => m.default),
		},
	},
});
