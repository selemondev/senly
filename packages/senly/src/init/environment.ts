/**
 * Boot-time environment validation (Phase 5 finding F7).
 *
 * The server reads its Daraja credentials and integration secrets from `process.env`
 * on demand (`@senly/env`'s `ENV` getters). Previously a missing secret was silently
 * `undefined` and only surfaced as a confusing failure deep in a money operation. This
 * validates the environment once, at boot, and reports every problem at once so a
 * misconfigured deployment stops immediately with an actionable message.
 *
 * Required: the four Daraja credentials the engine cannot authenticate or initiate an
 * STK push without. Optional integrations (reversal credentials, email, callback base
 * URL) are not required, but an empty value is always a misconfiguration and is flagged.
 */
import * as z from "zod";

const requiredSecret = z.string().trim().min(1, "must be set and non-empty");

export const environmentSchema = z.object({
	DARAJA_CONSUMER_KEY: requiredSecret,
	DARAJA_CONSUMER_SECRET: requiredSecret,
	DARAJA_BUSINESS_SHORT_CODE: requiredSecret,
	DARAJA_PASS_KEY: requiredSecret,
	// Money-out (reversal/refund/status/balance) credentials — optional, but
	// non-empty when provided. The security credential is either supplied
	// pre-encrypted (DARAJA_SECURITY_CREDENTIAL) or generated at call time from
	// the plaintext initiator password (DARAJA_INITIATOR_PASSWORD).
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
 * Validate an environment source against {@link environmentSchema}. Pure and
 * source-injected so it is trivially testable; pass `process.env` (or the `@senly/env`
 * proxy) at the boot call site. Returns every issue, not just the first.
 */
export const validateEnvironment = (
	source: Record<string, string | undefined>,
	options?: { production?: boolean },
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

	// Money-out credentials are a pair: reversals/refunds, transaction status, and
	// account balance all need BOTH the initiator name AND a security credential —
	// the latter supplied pre-encrypted (DARAJA_SECURITY_CREDENTIAL) or derived at
	// call time from the plaintext initiator password (DARAJA_INITIATOR_PASSWORD).
	// A half-configured pair passes the field checks but fails at the first refund
	// (2001) deep in a money op — flag it at boot instead.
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

	// In production, SENLY_URL is the Daraja callback base URL. If it is unset the
	// first STK push throws deep in a money op; if it is not https:// Daraja
	// silently drops every callback (payments never confirm). Fail fast at boot.
	if (options?.production) {
		const alreadyFlagged = issues.some(
			(issue) => issue.variable === "SENLY_URL",
		);
		const callbackBase = source.SENLY_URL?.trim();
		if (alreadyFlagged) {
			// The schema already reported SENLY_URL (present-but-empty); don't add a
			// second line for the same variable.
		} else if (!callbackBase) {
			issues.push({
				variable: "SENLY_URL",
				message:
					"is required in production (it is the Daraja callback base URL)",
			});
		} else if (!/^https:\/\//i.test(callbackBase)) {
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
