import { basename } from "node:path";

import { type PackageManager, runCommand } from "./project";

const RUNNERS: PackageManager[] = ["bun", "pnpm", "yarn", "npm"];

export const invokingRunner = (
	env: NodeJS.ProcessEnv = process.env,
): PackageManager | undefined => {
	const [name, version] =
		env.npm_config_user_agent?.split(" ")[0]?.split("/") ?? [];
	const fromAgent = RUNNERS.find((pm) => pm === name);
	if (fromAgent !== undefined) {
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

export const cli = (...words: string[]): string =>
	runCommand(invokingRunner() ?? "npm", "@senly/cli", words).join(" ");

export const quote = (
	arg: string,
	platform: NodeJS.Platform = process.platform,
): string => {
	if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
	return platform === "win32"
		? `"${arg.replaceAll('"', '""')}"`
		: `'${arg.replaceAll("'", "'\\''")}'`;
};

export const projectFlags = (options: {
	cwd?: string;
	config?: string;
}): string[] => [
	...(options.cwd ? ["--cwd", quote(options.cwd)] : []),
	...(options.config ? ["--config", quote(options.config)] : []),
];
