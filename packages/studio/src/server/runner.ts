import { basename } from "node:path";

type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

const RUNNERS: PackageManager[] = ["bun", "pnpm", "yarn", "npm"];

const RUN_PREFIX: Record<PackageManager, string> = {
	npm: "npx",
	pnpm: "pnpm dlx",
	yarn: "yarn dlx",
	bun: "bunx",
};

// Mirrors invokingRunner in packages/cli/src/core/runner.ts; Studio has no dependency on @senly/cli.
const invokingRunner = (env: NodeJS.ProcessEnv): PackageManager | undefined => {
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

export const studioCommand = (env: NodeJS.ProcessEnv): string =>
	`${RUN_PREFIX[invokingRunner(env) ?? "npm"]} @senly/studio`;
