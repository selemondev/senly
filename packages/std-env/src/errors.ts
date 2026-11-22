/** Why `getEnvVar` refused a variable. */
export type SenlyEnvEncryptedReason =
	| "encrypted"
	| "secret_reference"
	| "private_key";

const guidance = (
	variable: string,
	reason: SenlyEnvEncryptedReason,
	scheme: string | undefined,
): string => {
	switch (reason) {
		case "encrypted":
			return `${variable} holds an encrypted dotenvx value. Start the process with \`dotenvx run -- <command>\`, or call \`config()\` from @dotenvx/dotenvx before Senly loads, with the DOTENV_PRIVATE_KEY for that env file available to dotenvx.`;
		case "secret_reference":
			return `${variable} holds an unresolved ${scheme ?? "secret"} reference. Start the process with the secret manager's runner, ${scheme === "bw://" ? "\`bws run -- <command>\` for Bitwarden" : "\`op run -- <command>\` for 1Password"}, so ${variable} holds the resolved value.`;
		case "private_key":
			return `${variable} is a dotenvx decryption key and Senly never reads it. Remove the code that reads ${variable}.`;
	}
};

/** Thrown by `getEnvVar` for undecrypted ciphertext, an unresolved secret reference or a `DOTENV_PRIVATE_KEY*` name. */
export class SenlyEnvEncryptedError extends Error {
	readonly code = "SENLY_ENV_ENCRYPTED";
	readonly variable: string;
	readonly reason: SenlyEnvEncryptedReason;

	constructor(
		variable: string,
		reason: SenlyEnvEncryptedReason,
		options: { scheme?: "op://" | "bw://" } = {},
	) {
		super(guidance(variable, reason, options.scheme));
		this.name = "SenlyEnvEncryptedError";
		this.variable = variable;
		this.reason = reason;
	}
}
