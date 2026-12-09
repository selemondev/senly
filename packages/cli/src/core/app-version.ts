import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import pkg from "../../package.json" with { type: "json" };
import { CliError } from "./errors";

const major = (version: string): string | undefined =>
	/^v?(\d+)\./.exec(version)?.[1];

const isString = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

export const readAppCoreVersion = async (
	cwd: string,
): Promise<string | undefined> => {
	for (let dir = cwd; ; dir = dirname(dir)) {
		try {
			const manifest: { version?: unknown } = JSON.parse(
				await readFile(
					join(dir, "node_modules", "@senly", "core", "package.json"),
					"utf8",
				),
			);
			return isString(manifest.version) ? manifest.version : undefined;
		} catch {
			if (dirname(dir) === dir) return undefined;
		}
	}
};

export const requireMatchingCore = async (
	cwd: string,
	rerun: string,
	cliVersion: string = pkg.version,
): Promise<void> => {
	const appVersion = await readAppCoreVersion(cwd);
	if (appVersion === undefined) return;
	if (major(appVersion) === major(cliVersion)) return;
	throw new CliError({
		reason: "version_mismatch",
		message: `Can't run this command. The CLI is version ${cliVersion} and the app uses @senly/core ${appVersion}.`,
		rows: [
			["CLI", cliVersion],
			["App", `@senly/core ${appVersion}`],
		],
		fix: {
			text: "Run the CLI at the app's version:",
			command: rerun.replace("@senly/cli", `@senly/cli@${appVersion}`),
		},
		data: { cli: cliVersion, app: appVersion },
	});
};
