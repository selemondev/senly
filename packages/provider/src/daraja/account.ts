import { isProductionEnv } from "@senly/std-env";

import {
	defineEnv,
	ProviderConfigError,
	type ProviderMode,
	type ResolvedConfig,
	defineProviderLog,
	type ProviderHealth,
} from "../index";
import { createDarajaClient } from "./api/client";
import { API_ERROR_CODES } from "./api/responses";
import {
	type ConnectionSettings,
	type InitiatorCredentials,
	isValidCallbackSourceIpList,
	localSandboxUrl,
	parseCallbackSourceIps,
	SANDBOX_PASS_KEY,
	SANDBOX_SHORT_CODE,
	TILL_NUMBER,
} from "./api/settings";
import { openTransport } from "./api/transport";
import { tryNormalizeShortCode } from "./api/values";
import { b2cFields, configFields } from "./catalog";

function readInitiatorCredentials(
	prefix: "DARAJA_" | "DARAJA_B2C_",
	name?: string,
	password?: string,
	securityCredential?: string,
): InitiatorCredentials | undefined {
	if (!name && !password && !securityCredential) return;
	if (!name || !!password === !!securityCredential)
		throw new ProviderConfigError(
			`${prefix}INITIATOR_NAME`,
			`Set ${prefix}INITIATOR_NAME and exactly one of ${prefix}INITIATOR_PASSWORD or ${prefix}SECURITY_CREDENTIAL.`,
		);
	return {
		name: name.trim(),
		password,
		securityCredential: securityCredential?.trim(),
	};
}

function paybillMode(enabled?: string, verification?: string) {
	const c2bEnabled = enabled?.trim();
	const verificationMode = verification?.trim();
	if (c2bEnabled && c2bEnabled !== "true" && c2bEnabled !== "false")
		throw new ProviderConfigError(
			"DARAJA_C2B_ENABLED",
			"Set DARAJA_C2B_ENABLED to true or false.",
		);
	if (
		verificationMode &&
		(verificationMode !== "pull" || c2bEnabled !== "true")
	)
		throw new ProviderConfigError(
			"DARAJA_C2B_VERIFICATION",
			"Use DARAJA_C2B_VERIFICATION=pull with DARAJA_C2B_ENABLED=true.",
		);
	if (c2bEnabled === "true")
		return verificationMode === "pull" ? "pull" : "seen";
}

export function requiresHttps(read: (name: string) => string | undefined) {
	return (
		!localSandboxUrl(read(configFields.apiUrl.name)) ||
		isProductionEnv() ||
		read(configFields.environment.name)?.trim() === "production"
	);
}

function connectionSettings(
	config: ResolvedConfig<typeof configFields>,
	mode?: ProviderMode,
) {
	const apiUrl = localSandboxUrl(config.apiUrl);
	const environment = config.environment?.trim();
	if (
		config.apiUrl &&
		(!apiUrl ||
			mode === "live" ||
			isProductionEnv() ||
			environment === "production")
	)
		throw new ProviderConfigError(
			"DARAJA_API_URL",
			"DARAJA_API_URL requires a local sandbox in test mode outside production.",
		);
	if (
		environment &&
		(mode
			? environment !== (mode === "test" ? "sandbox" : "production")
			: !["sandbox", "production"].includes(environment))
	)
		throw new ProviderConfigError(
			"DARAJA_ENVIRONMENT",
			"Set DARAJA_ENVIRONMENT to sandbox in test mode or production in live mode.",
		);
	const businessShortCode = tryNormalizeShortCode(config.businessShortCode);
	if (!businessShortCode)
		throw new ProviderConfigError(
			"DARAJA_BUSINESS_SHORT_CODE",
			"Invalid Daraja short code. Expected a 5-9 digit shortcode.",
		);
	if (
		(mode === "live" || environment === "production") &&
		(businessShortCode === SANDBOX_SHORT_CODE ||
			config.passKey.trim() === SANDBOX_PASS_KEY)
	)
		throw new ProviderConfigError(
			businessShortCode === SANDBOX_SHORT_CODE
				? "DARAJA_BUSINESS_SHORT_CODE"
				: "DARAJA_PASS_KEY",
			"Daraja sandbox credentials cannot be used in live mode.",
		);
	const transactionType = config.transactionType?.trim() ?? "paybill";
	const tillNumber = config.tillNumber?.trim() ?? "";
	if (transactionType === "till" && !TILL_NUMBER.test(tillNumber))
		throw new ProviderConfigError(
			"DARAJA_TILL_NUMBER",
			"Expected a 5 to 10 digit DARAJA_TILL_NUMBER.",
		);
	const callbackSourceIps = [
		...parseCallbackSourceIps(config.callbackSourceIps),
	];
	if (!isValidCallbackSourceIpList(callbackSourceIps))
		throw new ProviderConfigError(
			"DARAJA_CALLBACK_SOURCE_IPS",
			"Invalid DARAJA_CALLBACK_SOURCE_IPS.",
		);
	if (transactionType !== "paybill" && transactionType !== "till")
		throw new ProviderConfigError(
			"DARAJA_TRANSACTION_TYPE",
			"Expected a paybill or till.",
		);
	if (transactionType === "paybill" && config.tillNumber)
		throw new ProviderConfigError(
			"DARAJA_TILL_NUMBER",
			"Set DARAJA_TRANSACTION_TYPE to till to use a till number.",
		);
	const paybill = paybillMode(config.c2bEnabled, config.c2bVerification);
	if (paybill && transactionType !== "paybill")
		throw new ProviderConfigError(
			"DARAJA_C2B_ENABLED",
			"DARAJA_C2B_ENABLED requires a paybill account.",
		);
	if (apiUrl) callbackSourceIps.push("127.0.0.1", "::1");
	const settings: ConnectionSettings & { callbackTokenSecret: string } = {
		apiUrl,
		environment:
			mode === "test" || environment === "sandbox" || apiUrl
				? "sandbox"
				: "production",
		stkTarget:
			transactionType === "till"
				? {
						transactionType,
						tillNumber,
					}
				: { transactionType },
		callbackSourceIps,
		callbackTokenSecret: config.callbackTokenSecret,
		collect: {
			businessShortCode,
			consumerKey: config.consumerKey,
			consumerSecret: config.consumerSecret,
			passKey: config.passKey,
		},
	};
	const primaryInitiator = readInitiatorCredentials(
		"DARAJA_",
		config.initiatorName,
		config.initiatorPassword,
		config.securityCredential,
	);
	if (primaryInitiator) {
		settings.refund = { initiator: primaryInitiator };
		settings.balance = { initiator: primaryInitiator };
	}
	const payoutCredentials = readInitiatorCredentials(
		"DARAJA_B2C_",
		config.b2cInitiatorName,
		config.b2cInitiatorPassword,
		config.b2cSecurityCredential,
	);
	const { b2cConsumerKey, b2cConsumerSecret, b2cShortCode } = config;
	if (
		payoutCredentials ||
		b2cConsumerKey ||
		b2cConsumerSecret ||
		b2cShortCode
	) {
		if (!!b2cConsumerKey !== !!b2cConsumerSecret)
			throw new ProviderConfigError(
				"DARAJA_B2C_CONSUMER_KEY",
				"Set DARAJA_B2C_CONSUMER_KEY and DARAJA_B2C_CONSUMER_SECRET together.",
			);
		const payoutInitiator = payoutCredentials ?? primaryInitiator;
		if (!payoutInitiator)
			throw new ProviderConfigError(
				"DARAJA_B2C_INITIATOR_NAME",
				"Set the Daraja initiator name and credentials for payouts.",
			);
		if (
			b2cShortCode &&
			tryNormalizeShortCode(b2cShortCode) !== businessShortCode
		)
			throw new ProviderConfigError(
				"DARAJA_B2C_SHORT_CODE",
				"DARAJA_B2C_SHORT_CODE must match DARAJA_BUSINESS_SHORT_CODE for this registration.",
			);
		settings.payout = {
			shortCode: businessShortCode,
			tokenApp: b2cConsumerKey ? "b2c" : "primary",
			consumerKey: b2cConsumerKey ?? config.consumerKey,
			consumerSecret: b2cConsumerSecret ?? config.consumerSecret,
			initiator: payoutInitiator,
		};
	}
	const account =
		settings.stkTarget.transactionType === "till"
			? businessShortCode + ":till:" + settings.stkTarget.tillNumber
			: businessShortCode;
	return { settings, account, callbackSourceIps, paybill };
}

type DarajaConfig = ReturnType<typeof connectionSettings>;

export const darajaEnv = defineEnv(configFields, connectionSettings);

export function enabledCallbacks(read: (name: string) => string | undefined) {
	const c2bEnabled = paybillMode(
		read(configFields.c2bEnabled.name),
		read(configFields.c2bVerification.name),
	);
	const payout = Object.values(b2cFields).some((field) =>
		read(field.name)?.trim(),
	);
	return [
		"stk",
		"reversal",
		...(payout ? (["payout"] as const) : []),
		...(payout || read(configFields.initiatorName.name)?.trim()
			? (["balance"] as const)
			: []),
		...(c2bEnabled ? (["c2bValidation", "c2bConfirmation"] as const) : []),
	] as const;
}

export type Connection = ReturnType<typeof openConnection>;

export function openConnection(
	config: DarajaConfig,
	callbackUrl: URL,
	key: string,
) {
	const { settings, account, callbackSourceIps, paybill } = config;
	if (!settings.apiUrl && callbackUrl.protocol !== "https:")
		throw new TypeError("Daraja requires an HTTPS callback URL.");
	const unsentRequestErrors = new WeakSet<object>();
	function markRequestNotSent(cause: unknown) {
		if (cause instanceof Object) unsentRequestErrors.add(cause);
	}
	function sendFailure(cause: unknown) {
		return cause instanceof Object && unsentRequestErrors.has(cause)
			? ({ type: "not_sent", reason: "request_not_sent" } as const)
			: ({ type: "outcome_unknown" } as const);
	}
	const { request, checkCredentials } = openTransport(
		settings,
		markRequestNotSent,
	);
	const client = createDarajaClient({
		settings: () => settings,
		callbackURL: () => callbackUrl.href,
		publicBaseURL: () => callbackUrl.origin,
		request,
		markRequestNotSent,
		now: () => new Date(),
	});

	const mode: ProviderMode =
		settings.environment === "sandbox" ? "test" : "live";
	async function health(
		{ network }: { network?: string },
		signal: AbortSignal,
	): Promise<ProviderHealth> {
		if (network !== undefined && network !== "mpesa")
			return { status: "inconclusive", holdSettlement: true };
		const log = defineProviderLog({
			action: "daraja.account.health",
			provider: { provider: key },
			details: { mode },
		});
		const status = await checkCredentials(signal);
		if (status === "passed") {
			log.info("Daraja accepted the configured credentials.", {
				outcome: "success",
			});
			return { status, holdSettlement: false };
		}
		if (status === "failed") {
			const error = API_ERROR_CODES.DARAJA_CREDENTIALS_REJECTED;
			log.error(error.message, { outcome: "failed", error });
			return { status, holdSettlement: false, code: error.code };
		}
		log.warn("Daraja did not confirm the credentials.", {
			outcome: "degraded",
		});
		return { status, holdSettlement: false };
	}

	return {
		key,
		mode,
		secret: settings.callbackTokenSecret,
		scope: JSON.stringify([mode, account, callbackUrl.pathname]),
		client,
		account,
		settings,
		health,
		sendFailure,
		sourceIps: callbackSourceIps,
		paybill,
	};
}
