import { defineCommand } from "../../framework/command";

export default defineCommand({
	name: "providers",
	summary: "Manage provider receiving account pins",
	group: "Set up",
	commands: {
		"accept-account": {
			summary: "Accept a changed receiving account for a provider network",
			load: () => import("./accept-account").then((m) => m.default),
		},
	},
});
