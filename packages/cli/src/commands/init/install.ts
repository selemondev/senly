import { reportCancel } from "../../core/abort";
import { CliError, nextStep } from "../../core/errors";
import { run } from "../../core/exec";
import type { Output } from "../../core/output";
import {
	detectPackageManager,
	PACKAGE_MANAGERS,
	type PackageManager,
} from "../../core/project";
import type { Prompts } from "../../core/prompt";
import { plain } from "../../core/redact";

interface InstallRequest {
	cwd: string;
	folder: string | null;
	commands: string[][];
	manager: PackageManager;
	interactive: boolean;
	packageCount: number;
	starter: boolean;
	fixedManager?: boolean;
	prompts: Prompts;
	output: Output;
}

const installLog = (text: string): string =>
	plain(text)
		.replace(
			/\b([\w-]*(?:key|secret|token|password|auth|url)[\w-]*[":'\s]*[=:]\s*)[^\n]+/gi,
			"$1[redacted]",
		)
		.replace(/\b(?:npm_|ghp_|github_pat_)[\w-]+/g, "[redacted]")
		.replace(/(https?:\/\/[^\s?]+)\?[^\s]+/gi, "$1")
		.trim()
		.split("\n")
		.slice(-30)
		.join("\n");

const withManager = (argv: string[], manager: PackageManager) => [
	manager,
	argv.length === 2 || manager === "npm" ? "install" : "add",
	...argv.slice(2),
];

export const installDependencies = async (input: InstallRequest) => {
	const { cwd, folder, interactive, packageCount, starter, prompts, output } =
		input;
	let manager = input.manager;
	const remaining = input.commands.map((args) => [...args]);
	const description =
		starter || packageCount === 0
			? "dependencies"
			: `${packageCount} ${packageCount === 1 ? "package" : "packages"}`;
	const retry = (text: string) => {
		const steps = [
			...(folder ? [nextStep("Go to the app", folder)] : []),
			...remaining.map((argv) => ({
				when: "Install dependencies",
				command: argv.join(" "),
				argv,
			})),
		];
		return {
			text,
			command: steps.map((step) => step.command).join(" && "),
			steps,
		};
	};
	while (remaining.length) {
		const spin = output.spinner({ indicator: "timer" });
		spin.start(`Installing ${description} with ${manager}`);
		let failure: CliError | undefined;
		let log = "";
		try {
			while (remaining[0]) {
				const [bin = manager, ...args] = remaining[0];
				const line = remaining[0].join(" ");
				reportCancel({
					state: "Project files are on disk. Installation was interrupted.",
					fix: retry("Install dependencies:"),
				});
				const result = await run(bin, args, { cwd });
				if (result.code !== 0) {
					log = installLog([result.stdout, result.stderr].join("\n"));
					failure = new CliError({
						reason: "install_failed",
						message: `Failed to install dependencies. ${bin} exited with code ${result.code}.`,
						rows: [
							["Command", line],
							["Files", "Project files are on disk."],
							["Detail", log.split("\n").slice(-5).join("\n") || "No output"],
						],
						fix: retry("Run:"),
						data: { command: line, exitCode: result.code },
					});
					break;
				}
				remaining.shift();
			}
		} catch (error) {
			if (error instanceof CliError && error.reason === "command_not_found")
				failure = error;
			else {
				spin.clear();
				throw error;
			}
		}
		if (!failure) {
			await spin.finishCycle(`Installed ${description} with ${manager}`);
			reportCancel({
				state: "The project files and dependencies are in place.",
			});
			break;
		}
		spin.clear();
		if (!interactive) throw failure;
		output.warn(failure.message);
		output.info(
			"Project files are on disk. Retrying only runs unfinished install commands.",
		);
		if (log) output.info(log.split("\n").slice(-3).join("\n"));
		const alternatives =
			input.fixedManager || (await detectPackageManager(cwd))
				? []
				: PACKAGE_MANAGERS.filter(
						(pm) =>
							pm !== manager &&
							(!starter ||
								(manager !== "bun" &&
									pm !== "bun" &&
									manager !== "yarn" &&
									pm !== "yarn")),
					);
		try {
			for (;;) {
				const action = await prompts.select({
					option: "--install",
					message: "How do you want to continue?",
					options: [
						{ value: "retry", label: `Retry with ${manager}` },
						...(alternatives.length
							? [{ value: "change", label: "Change package manager" }]
							: []),
						...(log
							? [
									{
										value: "log",
										label: "Show install log",
										hint: "Last 30 lines",
									},
								]
							: []),
						{ value: "skip", label: "Install later", hint: "Skip migration" },
						{ value: "cancel", label: "Stop setup" },
					],
				});
				if (action === "log") {
					output.note(log, "Install log");
					continue;
				}
				if (action === "cancel")
					throw new CliError({
						reason: "canceled",
						message: "Canceled. Project files are on disk.",
					});
				if (action === "skip") return { manager, remaining };
				if (action === "change") {
					manager = await prompts.select({
						option: "--package-manager",
						message: "Install with",
						options: alternatives.map((value) => ({ value, label: value })),
					});
					for (const [index, args] of remaining.entries())
						remaining[index] = withManager(args, manager);
				}
				break;
			}
		} catch (error) {
			if (error instanceof CliError && error.reason === "canceled")
				throw new CliError({
					reason: "canceled",
					message: "Canceled. Project files are on disk.",
					fix: retry("Resume installation:"),
				});
			throw error;
		}
	}
	return { manager, remaining };
};
