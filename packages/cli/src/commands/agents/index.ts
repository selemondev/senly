import { defineCommand } from "../../framework/command";

export default defineCommand({
	name: "agents",
	summary: "Teach coding agents to use Senly and hand them billing tasks",
	commands: {
		add: {
			summary: "Add the Senly rules and skill to coding agent files",
			load: () => import("./add").then((m) => m.default),
		},
		list: {
			summary:
				"List coding agents and whether the project has Senly rules for them",
			aliases: ["ls"],
			load: () => import("./list").then((m) => m.default),
		},
		remove: {
			summary: "Remove the Senly rules and skill from coding agent files",
			aliases: ["rm"],
			load: () => import("./remove").then((m) => m.default),
		},
		run: {
			summary: "Hand a billing task to a coding agent",
			load: () => import("./run").then((m) => m.default),
		},
	},
});
