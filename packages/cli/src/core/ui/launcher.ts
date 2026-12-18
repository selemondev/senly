import { basename, join, resolve } from "node:path";

import { BILLING_FILE_CANDIDATES } from "@senly/shared";

import type { Command } from "../../framework/command";
import { describeAll } from "../../framework/describe";
import { exists, readEnvEntries } from "../project";
import type { Choice, Prompts } from "../prompt";
import { plain } from "../redact";

type Action = Choice<string>;

const setup: Action = { value: "init", label: "Set up Senly", hint: "init" };
const check: Action = {
	value: "doctor",
	label: "Check project health",
	hint: "doctor",
};
const browse: Action = {
	value: "browse",
	label: "Search command help",
	hint: "help",
};
const reference: Action = {
	value: "help",
	label: "Show all commands",
	hint: "--help",
};

export const projectActions = async (
	cwd: string,
	config: string | undefined,
	env: NodeJS.ProcessEnv,
) => {
	const name = plain(basename(cwd)) || ".";
	const app = await exists(join(cwd, "package.json"), "file");
	const candidates = config ? [config] : BILLING_FILE_CANDIDATES;
	const billing = (
		await Promise.all(
			candidates.map((file) => exists(resolve(cwd, file), "file")),
		)
	).some(Boolean);
	if (!billing) {
		return {
			message: `${name} · ${app ? "Existing app" : "New project"}`,
			options: [
				{
					...setup,
					label: app ? "Add Senly to this app" : "Create an app with Senly",
				},
				{
					value: "preview-init",
					label: "Preview setup",
					hint: "init --dry-run",
				},
				check,
				browse,
				reference,
			],
		};
	}
	const entries = await readEnvEntries(cwd);
	const missing = ["SENLY_SECRET", "DATABASE_URL"].filter(
		(key) => !(env[key] ?? entries[key]?.value)?.trim(),
	);
	const options: Action[] = [
		check,
		{ value: "studio", label: "Open Studio", hint: "studio" },
		{
			value: "preview",
			label: "Preview database changes",
			hint: "migrate --dry-run",
		},
		{
			value: "providers",
			label: "Check payment providers",
			hint: "providers status",
		},
		{ value: "trigger", label: "Send a test event", hint: "trigger" },
		{ value: "listen", label: "Listen for webhooks", hint: "listen" },
		{ value: "agents", label: "Manage coding agents", hint: "agents" },
	];
	const adjust = {
		...setup,
		label: missing.length ? "Finish setup" : "Review setup",
	};
	if (missing.length && app) options.unshift(adjust);
	else options.push(adjust);
	return {
		message: `${name} · ${missing.length ? "Check " + missing.join(" and ") : "Senly"}`,
		options: [...options, browse, reference],
	};
};

export const browseCommands = async (
	root: Command,
	prompts: Prompts,
	group?: string,
): Promise<string[]> => {
	const { commands } = await describeAll(root);
	const options = commands
		.filter((doc) => !group || doc.path[0] === group)
		.map((doc) => ({
			value: doc.path.join(" "),
			hint: doc.summary,
		}));
	const selected = await prompts.autocomplete({
		option: "command",
		message: "View command help",
		placeholder: "Search by name or task…",
		options,
		maxItems: 8,
	});
	return [...selected.split(" "), "--help"];
};

export const launch = async (
	root: Command,
	prompts: Prompts,
	cwd: string,
	env: NodeJS.ProcessEnv,
	config?: string,
	group?: string,
): Promise<string[]> => {
	if (group === "help") return browseCommands(root, prompts);
	if (group && !["agents", "providers"].includes(group))
		return browseCommands(root, prompts, group);
	const menu =
		group === "agents"
			? {
					message: "Coding agents",
					options: [
						{
							value: "list",
							label: "Check installed rules",
							hint: "agents list",
						},
						{
							value: "add",
							label: "Add or update agent rules",
							hint: "agents add",
						},
						{
							value: "remove",
							label: "Review rules to remove",
							hint: "agents remove",
						},
						{ value: "browse", label: "Browse agent commands", hint: "help" },
					],
				}
			: group === "providers"
				? {
						message: "Payment providers",
						options: [
							{
								value: "status",
								label: "Check provider configuration",
								hint: "providers status",
							},
							{
								value: "account",
								label: "Review account change instructions",
								hint: "providers accept-account --help",
							},
						],
					}
				: await projectActions(cwd, config, env);
	const choice = await prompts.autocomplete({
		option: "command",
		message: menu.message,
		placeholder: "Filter actions…",
		options: menu.options,
		maxItems: 8,
	});
	switch (choice) {
		case "browse":
			return browseCommands(root, prompts, group);
		case "help":
			return ["--help"];
		case "preview-init":
			return ["init", "--dry-run"];
		case "preview":
			return ["migrate", "--dry-run"];
		case "account":
			return ["providers", "accept-account", "--help"];
		case "providers":
			return ["providers", "status"];
		case "agents":
			return launch(root, prompts, cwd, env, config, "agents");
		default:
			return group ? [group, choice] : [choice];
	}
};
