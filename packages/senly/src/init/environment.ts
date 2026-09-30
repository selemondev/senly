/**
 * Boot-time environment validation: reports every problem at once so a
 * misconfigured deployment stops with an actionable message instead of failing
 * deep in a money operation. The four Daraja credentials are required; optional
 * integrations are flagged only when present but empty.
 */
import * as z from "zod";

const requiredSecret = z.string().trim().min(1, "must be set and non-empty");

export const environmentSchema = z.object({
	DARAJA_CONSUMER_KEY: requiredSecret,
	DARAJA_CONSUMER_SECRET: requiredSecret,
	DARAJA_BUSINESS_SHORT_CODE: requiredSecret,
	DARAJA_PASS_KEY: requiredSecret,
	// Money-out credentials: optional, non-empty when provided.
	DARAJA_INITIATOR_NAME: requiredSecret.optional(),
	DARAJA_SECURITY_CREDENTIAL: requiredSecret.optional(),
	DARAJA_INITIATOR_PASSWORD: requiredSecret.optional(),
	// Optional integrations / callback base URL — non-empty when provided.
	RESEND_API_KEY: requiredSecret.optional(),
	SENLY_URL: requiredSecret.optional(),
});

export interface EnvironmentIssue {
	variable: string;
	message: string;
}

export interface EnvironmentValidation {
	ok: boolean;
	issues: EnvironmentIssue[];
}

/**
 * Validate an environment source against {@link environmentSchema}, returning
 * every issue rather than just the first.
 */
export const validateEnvironment = (
	source: Record<string, string | undefined>,
	options?: { production?: boolean; baseURL?: string },
): EnvironmentValidation => {
	const issues: EnvironmentIssue[] = [];

	const parsed = environmentSchema.safeParse(source);
	if (!parsed.success) {
		for (const issue of parsed.error.issues) {
			const variable = String(issue.path[0] ?? "environment");
			const message =
				source[variable] === undefined
					? "is required but not set"
					: issue.message || "is invalid";
			issues.push({ variable, message });
		}
	}

	// Money-out credentials are a pair: the initiator name AND a security credential
	// (pre-encrypted or derived from the initiator password). A half-configured pair
	// fails at the first refund, so flag it at boot.
	const hasInitiator = Boolean(source.DARAJA_INITIATOR_NAME?.trim());
	const hasCredential =
		Boolean(source.DARAJA_SECURITY_CREDENTIAL?.trim()) ||
		Boolean(source.DARAJA_INITIATOR_PASSWORD?.trim());
	if (hasInitiator !== hasCredential) {
		issues.push({
			variable: hasInitiator
				? "DARAJA_SECURITY_CREDENTIAL"
				: "DARAJA_INITIATOR_NAME",
			message: hasInitiator
				? "requires a security credential: set DARAJA_SECURITY_CREDENTIAL (pre-encrypted) or DARAJA_INITIATOR_PASSWORD (encrypted at call time) for refunds/reversals/transaction status/account balance"
				: "must be set together with the money-out security credential (both are required for refunds/reversals/transaction status/account balance)",
		});
	}

	// In production the Daraja callback base URL is `options.baseURL` when set,
	// otherwise SENLY_URL. If it is unset the first STK push throws deep in a money
	// op; if it is not https:// Daraja silently drops every callback (payments never
	// confirm). Fail fast at boot.
	if (options?.production) {
		const optionBase = options.baseURL?.trim();
		const envBase = source.SENLY_URL?.trim();
		const alreadyFlagged = issues.some(
			(issue) => issue.variable === "SENLY_URL",
		);
		if (optionBase) {
			if (!/^https:\/\//i.test(optionBase)) {
				issues.push({
					variable: "baseURL",
					message:
						"must be an https:// URL in production (it overrides SENLY_URL as the Daraja callback base URL, and Daraja rejects non-HTTPS callback URLs)",
				});
			}
		} else if (alreadyFlagged) {
			// The schema already reported SENLY_URL (present-but-empty); don't add a
			// second line for the same variable.
		} else if (!envBase) {
			issues.push({
				variable: "SENLY_URL",
				message:
					"is required in production (it is the Daraja callback base URL)",
			});
		} else if (!/^https:\/\//i.test(envBase)) {
			issues.push({
				variable: "SENLY_URL",
				message:
					"must be an https:// URL in production (Daraja rejects non-HTTPS callback URLs)",
			});
		}
	}

	return { ok: issues.length === 0, issues };
};

/** Render issues as an indented, human-readable list for a boot error message. */
export const formatEnvironmentIssues = (issues: EnvironmentIssue[]): string =>
	issues.map((issue) => `  - ${issue.variable}: ${issue.message}`).join("\n");
