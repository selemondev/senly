import { createRequire } from "node:module";
import { join } from "node:path";

import type * as Dotenvx from "@dotenvx/dotenvx";
import { SenlyEnvEncryptedError } from "@senly/core/errors";

import { CliError } from "./errors";
import { ENV_FILES, type EnvEntry } from "./project";

export const isEncrypted = (value: string | undefined): boolean =>
	value?.startsWith("encrypted:") === true;

const isDecrypted = (value: string | undefined): value is string =>
	value !== undefined && !isEncrypted(value);

const DECRYPT_ERRORS = [
	"MISSING_ENV_FILE",
	"MISSING_PRIVATE_KEY",
	"INVALID_PRIVATE_KEY",
	"WRONG_PRIVATE_KEY",
	"MISPAIRED_PRIVATE_KEY",
	"DECRYPTION_FAILED",
	"MALFORMED_ENCRYPTED_DATA",
];

const projectDotenvx = (cwd: string): typeof Dotenvx | undefined => {
	const requireFromApp = createRequire(join(cwd, "package.json"));
	try {
		requireFromApp.resolve("@dotenvx/dotenvx");
	} catch {
		return undefined;
	}
	return requireFromApp("@dotenvx/dotenvx");
};

const decryptWithDotenvx = (cwd: string, files: string[]) => {
	const dotenvx = projectDotenvx(cwd);
	if (dotenvx === undefined) return {};
	const processEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith("DOTENV_PRIVATE_KEY") && value !== undefined) {
			processEnv[key] = value;
		}
	}
	try {
		dotenvx.config({
			path: files.map((file) => join(cwd, file)),
			processEnv,
			overload: true,
			quiet: true,
			ignore: DECRYPT_ERRORS,
		});
	} catch {
		return {};
	}
	return processEnv;
};

export const resolveEncryptedEnv = (
	cwd: string,
	entries: Record<string, EnvEntry>,
) => {
	const pending = Object.entries(entries).filter(
		([key, entry]) =>
			isEncrypted(entry.value) && !isDecrypted(process.env[key]),
	);
	if (pending.length === 0) return {};

	const present = new Set(Object.values(entries).map((entry) => entry.file));
	const decrypted = decryptWithDotenvx(
		cwd,
		ENV_FILES.filter((file) => present.has(file)),
	);

	const resolved: Record<string, string> = {};
	const missing: [string, EnvEntry][] = [];
	for (const [key, entry] of pending) {
		const value = decrypted[key];
		if (isDecrypted(value)) resolved[key] = value;
		else missing.push([key, entry]);
	}
	const [first] = missing;
	if (first === undefined) return resolved;

	const names = missing.map(([key]) => key);
	const files = [...new Set(missing.map(([, entry]) => entry.file))];
	throw new CliError({
		reason: "env_not_decrypted",
		message: `Couldn't decrypt ${names.join(", ")} in ${files.join(", ")}.`,
		why: new SenlyEnvEncryptedError(first[0], "encrypted").message,
		rows: [
			["Encrypted", names.join(", ")],
			["Env files", files.join(", ")],
		],
		data: { names, files },
	});
};
