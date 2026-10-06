import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { confirm, isCancel, select, text } from "@clack/prompts";
import { defineCommand } from "citty";

import { CANDIDATES } from "../../core/config";
import { CliError, EXIT } from "../../core/errors";
import { run } from "../../core/exec";
import { sharedArgs } from "../../core/flags";
import { createOutput } from "../../core/output";
import {
	detectProject,
	exists,
	type FrameworkId,
	runCommand,
} from "../../core/project";
import { type EnvAnswers, maskEnv } from "./env";
import { type FileStatus, inspectBilling, planInit, renderTree } from "./plan";
import { FRAMEWORK_LABELS, TEMPLATES } from "./templates";

const BASE_PATH = "/api/billing";

const STATUS_LABELS: Record<FileStatus, string> = {
	create: "new",
	update: "edit",
	unchanged: "no changes",
	manual: "add by hand",
};

const isFramework = (value: string): value is FrameworkId =>
	Object.hasOwn(TEMPLATES, value);

/** Throws when the user cancels a prompt (Ctrl+C or Esc), so nothing is written; `rerun` is the fix line. */
const answer = <T>(value: T, rerun: string): Exclude<T, symbol> => {
	if (isCancel(value)) {
		throw new CliError({
			code: "CANCELLED",
			message: "Setup cancelled",
			why: "Nothing was written.",
			fix: rerun,
			exit: EXIT.refused,
		});
	}
	// SAFETY: the cancel symbol is the only symbol a clack prompt resolves to, and isCancel ruled it out.
	return value as Exclude<T, symbol>;
};

export default defineCommand({
	meta: {
		name: "init",
		description:
			"Add Senly billing to this app: billing file, route, env and packages",
	},
	args: {
		...sharedArgs,
		framework: {
			type: "string",
			description: `Framework to set up (${Object.keys(TEMPLATES).join(", ")})`,
			valueHint: "id",
		},
		tunnel: {
			type: "boolean",
			description: "Add the dev tunnel so payment callbacks reach your machine",
			default: false,
		},
		install: {
			type: "boolean",
			description: "Install the Senly packages with your package manager",
			negativeDescription: "Write the files only and print the install command",
			default: true,
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const cwd = resolve(args.cwd ?? process.cwd());
		const interactive =
			!args.json &&
			!args.yes &&
			process.stdin.isTTY === true &&
			process.stdout.isTTY === true;
		output.intro("Set up Senly billing");
		const project = await detectProject(cwd);
		const cli = (argv: string[]) =>
			runCommand(project.packageManager, "@senly/cli", argv).join(" ");

		let framework: FrameworkId;
		if (args.framework !== undefined) {
			if (!isFramework(args.framework)) {
				throw new CliError({
					code: "UNKNOWN_FRAMEWORK",
					message: `Unknown framework: ${args.framework}`,
					why: `--framework takes one of: ${Object.keys(TEMPLATES).join(", ")}.`,
					fix: cli(["init", "--framework", "next"]),
					exit: EXIT.usage,
				});
			}
			framework = args.framework;
		} else if (project.framework !== null) {
			framework = project.framework;
		} else if (interactive) {
			framework = answer(
				await select<FrameworkId>({
					message: "Which framework does this app use?",
					options: Object.entries(FRAMEWORK_LABELS).flatMap(([value, label]) =>
						isFramework(value) ? [{ value, label }] : [],
					),
					initialValue: project.packageManager === "bun" ? "bun" : "node",
				}),
				cli(["init"]),
			);
		} else {
			throw new CliError({
				code: "FRAMEWORK_UNKNOWN",
				message: "Couldn't tell which framework this app uses",
				why: "None of the supported frameworks is in package.json.",
				fix: cli(["init", "--framework", "hono", "--yes"]),
				exit: EXIT.usage,
			});
		}

		const config =
			args.config === undefined
				? undefined
				: relative(cwd, resolve(cwd, args.config)).split(sep).join("/");
		const { existing } = await inspectBilling({
			project,
			framework,
			basePath: BASE_PATH,
			tunnel: false,
			config,
		});
		let tunnel =
			args.tunnel || (existing?.source.includes("cloudflare(") ?? false);
		const answers: EnvAnswers = {};
		const rerun = cli(["init", "--framework", framework]);
		if (interactive) {
			output.info(
				`${FRAMEWORK_LABELS[framework]} app, ${project.typescript ? "TypeScript" : "JavaScript"}, ${project.packageManager}`,
			);
			if (!("DATABASE_URL" in project.env)) {
				answers.databaseUrl = answer(
					await text({
						message: "Database URL (leave empty to set it later)",
						placeholder: "postgres://localhost:5432/app",
						defaultValue: "",
					}),
					rerun,
				);
			}
			if (!("DARAJA_CONSUMER_KEY" in project.env)) {
				answers.consumerKey = answer(
					await text({
						message:
							"Payment provider sandbox consumer key (leave empty to skip)",
						defaultValue: "",
					}),
					rerun,
				);
			}
			if (answers.consumerKey && !("DARAJA_CONSUMER_SECRET" in project.env)) {
				answers.consumerSecret = answer(
					await text({ message: "Sandbox consumer secret", defaultValue: "" }),
					rerun,
				);
			}
			if (!tunnel) {
				tunnel = answer(
					await confirm({
						message:
							"Add the dev tunnel? It gives payment callbacks a public URL to your machine.",
						initialValue: false,
					}),
					rerun,
				);
			}
		}

		const plan = await planInit({
			project,
			framework,
			basePath: BASE_PATH,
			tunnel,
			answers,
			config,
		});
		const writes = plan.files.filter(
			(file) => file.status === "create" || file.status === "update",
		);
		const manual = plan.files.filter((file) => file.status === "manual");
		const envChanged = plan.env.added.length > 0;
		const install = args.install ? plan.install.packages : [];
		const command = plan.install.command;
		const installReport =
			command.length === 0
				? null
				: { command: command.join(" "), ran: install.length > 0 };
		const skippedInstall =
			!args.install && command.length > 0 ? command.join(" ") : null;
		// Discovery takes the first candidate that exists, so migrate needs --config for any other billing file.
		let discovered: string | undefined;
		for (const candidate of CANDIDATES) {
			if (
				writes.some((file) => file.path === candidate) ||
				(await exists(join(cwd, candidate), "file"))
			) {
				discovered = candidate;
				break;
			}
		}
		const configArgs =
			config === undefined || config === discovered
				? []
				: [
						"--config",
						/^[\w@%+=:,./-]+$/.test(config) ? config : `'${config}'`,
					];
		const next = [cli(["migrate", ...configArgs]), cli(["agents"])] as const;
		const showManual = (): void => {
			for (const file of manual) {
				output.warn(`${file.path} exists, so add billing to it by hand.`);
				output.note(file.manual, file.path);
			}
		};
		const remind = (): void => {
			if (plan.env.empty.length > 0) {
				output.warn(
					`Fill in ${plan.env.empty.join(", ")} in ${plan.env.path} before you start the app.`,
				);
			}
			if (skippedInstall !== null)
				output.info(`Install the Senly packages: ${skippedInstall}`);
		};

		if (writes.length === 0 && !envChanged && install.length === 0) {
			showManual();
			remind();
			output.outro(
				manual.length === 0 ? "Already set up" : "Nothing else to change",
			);
			output.result({
				framework,
				billing: plan.billing,
				written: [],
				manual: manual.map((file) => file.path),
				env: { added: [], empty: plan.env.empty },
				install: installReport,
				next,
			});
			return;
		}

		output.note(
			renderTree([
				...plan.files.map((file) => ({
					path: file.path,
					label: STATUS_LABELS[file.status],
				})),
				...(envChanged
					? [
							{
								path: plan.env.path,
								label: `${plan.env.before === null ? "new" : "edit"}: ${plan.env.added.length} keys`,
							},
						]
					: []),
			]),
			"Plan",
		);
		for (const file of writes) output.diff(file.path, file.before, file.after);
		if (envChanged) {
			output.diff(
				plan.env.path,
				plan.env.before === null ? null : maskEnv(plan.env.before),
				maskEnv(plan.env.after),
			);
		}
		if (install.length > 0)
			output.info(`Then run: ${plan.install.command.join(" ")}`);

		if (!args.yes) {
			if (!interactive) {
				throw new CliError({
					code: "CONFIRM_REQUIRED",
					message: "Not writing files without confirmation",
					why: "There's no terminal to ask in and --yes wasn't passed.",
					fix: `${rerun} --yes`,
					exit: EXIT.refused,
				});
			}
			if (!answer(await confirm({ message: "Apply these changes?" }), rerun)) {
				output.outro("Nothing written.");
				return;
			}
		}

		const written: string[] = [];
		for (const file of writes) {
			const path = join(cwd, file.path);
			await mkdir(dirname(path), { recursive: true });
			await writeFile(path, file.after);
			written.push(file.path);
			output.success(file.path);
		}
		if (envChanged) {
			await writeFile(join(cwd, plan.env.path), plan.env.after);
			written.push(plan.env.path);
			output.success(`${plan.env.path} (${plan.env.added.join(", ")})`);
		}
		showManual();

		if (install.length > 0) {
			const spin = output.spinner();
			spin.start(`Installing ${install.join(", ")}`);
			const [bin = "npm", ...rest] = command;
			const result = await run(bin, rest, { cwd });
			if (result.code !== 0) {
				spin.error("Install failed");
				const detail = (result.stderr || result.stdout)
					.trim()
					.split("\n")
					.slice(-5)
					.join("\n");
				throw new CliError({
					code: "INSTALL_FAILED",
					message: "Couldn't install the Senly packages",
					why: `${command.join(" ")} exited with code ${result.code}. Your files are written.${detail === "" ? "" : `\n${detail}`}`,
					fix: command.join(" "),
				});
			}
			spin.stop(`Installed ${install.join(", ")}`);
		}

		remind();
		const width = Math.max(next[0].length, next[1].length);
		output.note(
			[
				`${next[0].padEnd(width)}   Create the billing tables`,
				`${next[1].padEnd(width)}   Teach your coding agents to use Senly`,
			].join("\n"),
			"Next",
		);
		output.outro(`Billing is mounted at ${BASE_PATH}. Next: ${next[0]}`);
		output.result({
			framework,
			billing: plan.billing,
			written,
			manual: manual.map((file) => file.path),
			env: { added: plan.env.added, empty: plan.env.empty },
			install: installReport,
			next,
		});
	},
});
