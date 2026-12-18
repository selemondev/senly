import { defineCommand } from "../../framework/command";

export default defineCommand({
	name: "providers",
	summary: "Check provider settings and manage receiving accounts",
	group: "Set up",
	commands: {
		status: {
			summary: "Check local provider settings and required packages",
			load: () => import("./status").then((m) => m.default),
		},
		"accept-account": {
			summary: "Accept a changed receiving account for a provider network",
			load: () => import("./accept-account").then((m) => m.default),
		},
	},
});
