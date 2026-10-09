import { basename } from "node:path";

import { type PackageManager, runCommand } from "./project";

const RUNNERS: PackageManager[] = ["bun", "pnpm", "yarn", "npm"];

/**
 * The package manager whose one-off runner started this process (npx, bunx, pnpm dlx, yarn dlx), read from the
 * variables each of them sets. Undefined when the CLI was started directly, e.g. from a global install.
 */
export const invokingRunner = (
	env: NodeJS.ProcessEnv = process.env,
): PackageManager | undefined => {
	const [name, version] =
		env.npm_config_user_agent?.split(" ")[0]?.split("/") ?? [];
	const fromAgent = RUNNERS.find((pm) => pm === name);
	if (fromAgent !== undefined) {
		// Yarn 1 has no dlx, and npx works wherever yarn 1 does.
		return fromAgent === "yarn" && version?.startsWith("1.")
			? "npm"
			: fromAgent;
	}
	const execPath = env.npm_execpath;
	if (execPath === undefined) return undefined;
	const file = basename(execPath);
	return RUNNERS.find(
		(pm) =>
			file === pm || file.startsWith(`${pm}-`) || file.startsWith(`${pm}.`),
	);
};

/** A `@senly/cli` command line for fix and help text, run the way the user ran this one (npx by default). */
export const cli = (...words: string[]): string =>
	runCommand(invokingRunner() ?? "npm", "@senly/cli", words).join(" ");

/**
 * Quotes `arg` for the user's shell when it needs it: POSIX single quotes, or on Windows double quotes, which cmd.exe
 * and PowerShell both read (a literal `"` doubles).
 */
export const quote = (
	arg: string,
	platform: NodeJS.Platform = process.platform,
): string => {
	if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
	return platform === "win32"
		? `"${arg.replaceAll('"', '""')}"`
		: `'${arg.replaceAll("'", "'\\''")}'`;
};
