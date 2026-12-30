import { defineCommand } from "./framework/command";

export { runCli } from "./framework/run";

export const main = defineCommand({
	name: "senly",
	summary: "Set up, migrate and debug Senly billing",
	commands: {
		init: {
			summary: "Set up Senly in an app",
			group: "Set up",
			load: () => import("./commands/init").then((m) => m.default),
		},
		doctor: {
			summary: "Check the Senly setup",
			group: "Set up",
			load: () => import("./commands/doctor").then((m) => m.default),
		},
		upgrade: {
			summary: "Rewrite app code for the changes between two Senly versions",
			group: "Set up",
			load: () => import("./commands/upgrade").then((m) => m.default),
		},
		cloudflare: {
			summary: "Deploy Studio and payment callbacks to Cloudflare",
			group: "Set up",
			load: () => import("./commands/cloudflare").then((m) => m.default),
		},
		studio: {
			summary: "Open Studio on the billing file",
			group: "Set up",
			load: () => import("./commands/studio").then((m) => m.default),
		},
		migrate: {
			summary: "Apply billing file changes to the database",
			group: "Database",
			load: () => import("./commands/migrate").then((m) => m.default),
		},
		generate: {
			summary: "Write billing file changes to a migration file",
			group: "Database",
			load: () => import("./commands/generate").then((m) => m.default),
		},
		rehash: {
			summary: "Recompute payer hashes after the instance secret changes",
			group: "Database",
			load: () => import("./commands/rehash").then((m) => m.default),
		},
		listen: {
			summary: "Forward webhook events to the app",
			group: "Test payments",
			load: () => import("./commands/listen").then((m) => m.default),
		},
		trigger: {
			summary: "Send a test event through the running app",
			group: "Test payments",
			load: () => import("./commands/trigger").then((m) => m.default),
		},
		clocks: {
			summary: "Move test clock time forward and simulate payment outcomes",
			group: "Test payments",
			aliases: ["clock"],
			load: () => import("./commands/clocks").then((m) => m.default),
		},
		dev: {
			summary: "Run local EVM and Solana chains and pay local attempts",
			group: "Test payments",
			load: () => import("./commands/dev").then((m) => m.default),
		},
		ai: {
			summary: "Hand a billing task to a coding agent",
			group: "Coding agents",
			load: () => import("./commands/agents/run").then((m) => m.ai),
		},
		agents: {
			summary: "Teach coding agents to use Senly and hand them billing tasks",
			group: "Coding agents",
			load: () => import("./commands/agents").then((m) => m.default),
		},
		mcp: {
			summary: "Start @senly/mcp auto-configured for this project",
			group: "Coding agents",
			load: () => import("./commands/mcp").then((m) => m.default),
		},
		paybill: {
			summary: "Set up paybill payments",
			group: "Set up",
			load: () => import("./commands/paybill").then((m) => m.default),
		},
		providers: {
			summary: "Check provider settings and manage receiving accounts",
			group: "Set up",
			load: () => import("./commands/providers").then((m) => m.default),
		},
		telemetry: {
			summary: "Show, turn on or turn off usage telemetry",
			group: "Settings",
			load: () => import("./commands/telemetry").then((m) => m.default),
		},
		help: {
			summary: "Show help for a command, list every command or search them",
			group: "Settings",
			load: () => import("./commands/help").then((m) => m.default),
		},
		completion: {
			summary: "Print shell completion for bash, zsh or fish",
			group: "Settings",
			load: () => import("./commands/completion").then((m) => m.default),
		},
	},
});
