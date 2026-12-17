import { SenlyEnvEncryptedError } from "@senly/core/errors";

import { CliError } from "./errors";
import { decryptEnvEntries, type EnvEntry } from "./project";

export const resolveEncryptedEnv = (
	cwd: string,
	entries: Record<string, EnvEntry>,
) => {
	const { resolved, missing } = decryptEnvEntries(cwd, entries);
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
