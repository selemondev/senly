import * as z from "zod";

const SANDBOX_SHORT_CODE = "174379";
const SANDBOX_PASS_KEY =
	"bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919";

const requiredSecret = z.string().trim().min(1, "must be set and non-empty");

export const environmentSchema = z.object({
	DARAJA_CONSUMER_KEY: requiredSecret,
	DARAJA_CONSUMER_SECRET: requiredSecret,
	DARAJA_BUSINESS_SHORT_CODE: requiredSecret,
	DARAJA_PASS_KEY: requiredSecret,
	DARAJA_INITIATOR_NAME: requiredSecret.optional(),
	DARAJA_SECURITY_CREDENTIAL: requiredSecret.optional(),
	DARAJA_INITIATOR_PASSWORD: requiredSecret.optional(),
	DARAJA_B2C_CONSUMER_KEY: requiredSecret.optional(),
	DARAJA_B2C_CONSUMER_SECRET: requiredSecret.optional(),
	DARAJA_B2C_SHORT_CODE: requiredSecret.optional(),
	DARAJA_B2C_INITIATOR_NAME: requiredSecret.optional(),
	DARAJA_B2C_SECURITY_CREDENTIAL: requiredSecret.optional(),
	DARAJA_B2C_INITIATOR_PASSWORD: requiredSecret.optional(),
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

	const hasB2CKey = Boolean(source.DARAJA_B2C_CONSUMER_KEY?.trim());
	const hasB2CSecret = Boolean(source.DARAJA_B2C_CONSUMER_SECRET?.trim());
	if (hasB2CKey !== hasB2CSecret) {
		issues.push({
			variable: hasB2CKey
				? "DARAJA_B2C_CONSUMER_SECRET"
				: "DARAJA_B2C_CONSUMER_KEY",
			message:
				"must be set together with the other consumer credential of the second Daraja app that sends B2C payouts",
		});
	}

	const hasB2CInitiator = Boolean(source.DARAJA_B2C_INITIATOR_NAME?.trim());
	const hasB2CCredential =
		Boolean(source.DARAJA_B2C_SECURITY_CREDENTIAL?.trim()) ||
		Boolean(source.DARAJA_B2C_INITIATOR_PASSWORD?.trim());
	if (hasB2CInitiator !== hasB2CCredential) {
		issues.push({
			variable: hasB2CInitiator
				? "DARAJA_B2C_SECURITY_CREDENTIAL"
				: "DARAJA_B2C_INITIATOR_NAME",
			message: hasB2CInitiator
				? "requires a security credential: set DARAJA_B2C_SECURITY_CREDENTIAL (pre-encrypted) or DARAJA_B2C_INITIATOR_PASSWORD (encrypted at call time) for B2C payouts"
				: "must be set together with the B2C security credential (both are required for B2C payouts)",
		});
	}

	if (options?.production) {
		if (source.DARAJA_BUSINESS_SHORT_CODE?.trim() === SANDBOX_SHORT_CODE) {
			issues.push({
				variable: "DARAJA_BUSINESS_SHORT_CODE",
				message: `${SANDBOX_SHORT_CODE} is the public Daraja sandbox shortcode, but the production Daraja host is selected. Set the paybill or till number issued for the app, or set NODE_ENV=development to use the sandbox`,
			});
		}
		if (source.DARAJA_PASS_KEY?.trim() === SANDBOX_PASS_KEY) {
			issues.push({
				variable: "DARAJA_PASS_KEY",
				message:
					"is the public Daraja sandbox passkey, but the production Daraja host is selected. Set the passkey issued for the app, or set NODE_ENV=development to use the sandbox",
			});
		}
		const optionBase = options.baseURL?.trim();
		const envBase = source.SENLY_URL?.trim();
		const nodeEnv = `NODE_ENV is "${source.NODE_ENV ?? "unset"}"`;
		const alreadyFlagged = issues.some(
			(issue) => issue.variable === "SENLY_URL",
		);
		if (optionBase) {
			if (!/^https:\/\//i.test(optionBase)) {
				issues.push({
					variable: "baseURL",
					message: `must be an https:// URL in production (it overrides SENLY_URL as the Daraja callback base URL, and Daraja rejects non-HTTPS callback URLs; ${nodeEnv})`,
				});
			}
		} else if (alreadyFlagged) {
			// The schema already reported SENLY_URL (present-but-empty); don't add a
			// second line for the same variable.
		} else if (!envBase) {
			issues.push({
				variable: "SENLY_URL",
				message: `is required in production (it is the Daraja callback base URL; ${nodeEnv})`,
			});
		} else if (!/^https:\/\//i.test(envBase)) {
			issues.push({
				variable: "SENLY_URL",
				message: `must be an https:// URL in production (Daraja rejects non-HTTPS callback URLs; ${nodeEnv})`,
			});
		}
	}

	return { ok: issues.length === 0, issues };
};

export const formatEnvironmentIssues = (issues: EnvironmentIssue[]): string =>
	issues.map((issue) => `  - ${issue.variable}: ${issue.message}`).join("\n");
