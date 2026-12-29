import { isProductionEnv } from "@senly/std-env";

import type { ProviderMode, ResolvedConfig } from "../../index";
import { b2cFields, configFields } from "../configuration/environment";
import { normalizeShortCode } from "../protocol/phone";
import {
	type InitiatorCredentials,
	type ConnectionSettings,
	isValidCallbackSourceIpList,
	localSandboxUrl,
	parseCallbackSourceIps,
	SANDBOX_PASS_KEY,
	SANDBOX_SHORT_CODE,
	TILL_NUMBER,
} from "../protocol/settings";
import { createClient, type PaymentClient } from "./client";
import { openTransport } from "./transport";

export interface OperationContext<Method extends keyof PaymentClient> {
	client: Pick<PaymentClient, Method>;
	account: string;
	secret: string;
	scope: string;
	sourceIps: readonly string[];
	sendFailure: ReturnType<typeof openConnection>["sendFailure"];
}

function readInitiatorCredentials(
	prefix: "DARAJA_" | "DARAJA_B2C_",
	name?: string,
	password?: string,
	securityCredential?: string,
): InitiatorCredentials | undefined {
	if (!name && !password && !securityCredential) return;
	if (!name || !!password === !!securityCredential)
		throw new TypeError(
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
		throw new TypeError("Set DARAJA_C2B_ENABLED to true or false.");
	if (
		verificationMode &&
		(verificationMode !== "pull" || c2bEnabled !== "true")
	)
		throw new TypeError(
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

export function openConnection(
	config: ResolvedConfig<typeof configFields>,
	mode: ProviderMode,
	callbackUrl: URL,
) {
	const apiUrl = localSandboxUrl(config.apiUrl);
	const environment = config.environment?.trim();
	if (
		config.apiUrl &&
		(!apiUrl ||
			mode !== "test" ||
			isProductionEnv() ||
			environment === "production")
	)
		throw new TypeError(
			"DARAJA_API_URL requires a local sandbox in test mode outside production.",
		);
	if (
		environment &&
		environment !== (mode === "test" ? "sandbox" : "production")
	)
		throw new TypeError(
			"Set DARAJA_ENVIRONMENT to sandbox in test mode or production in live mode.",
		);
	if (!apiUrl && callbackUrl.protocol !== "https:")
		throw new TypeError("Daraja requires an HTTPS callback URL.");
	const businessShortCode = normalizeShortCode(config.businessShortCode);
	if (
		mode === "live" &&
		(businessShortCode === SANDBOX_SHORT_CODE ||
			config.passKey.trim() === SANDBOX_PASS_KEY)
	)
		throw new TypeError(
			"Daraja sandbox credentials cannot be used in live mode.",
		);
	const transactionType = config.transactionType?.trim() ?? "paybill";
	const tillNumber = config.tillNumber?.trim() ?? "";
	if (transactionType === "till" && !TILL_NUMBER.test(tillNumber))
		throw new TypeError("Expected a 5 to 10 digit DARAJA_TILL_NUMBER.");
	const callbackSourceIps = [
		...parseCallbackSourceIps(config.callbackSourceIps),
	];
	if (!isValidCallbackSourceIpList(callbackSourceIps))
		throw new TypeError("Invalid DARAJA_CALLBACK_SOURCE_IPS.");
	if (transactionType !== "paybill" && transactionType !== "till")
		throw new TypeError("Expected a paybill or till.");
	if (transactionType === "paybill" && config.tillNumber)
		throw new TypeError(
			"Set DARAJA_TRANSACTION_TYPE to till to use a till number.",
		);
	const paybill = paybillMode(config.c2bEnabled, config.c2bVerification);
	if (paybill && transactionType !== "paybill")
		throw new TypeError("DARAJA_C2B_ENABLED requires a paybill account.");
	if (apiUrl) callbackSourceIps.push("127.0.0.1", "::1");
	const settings: ConnectionSettings = {
		apiUrl,
		environment: mode === "test" ? "sandbox" : "production",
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
			throw new TypeError(
				"Set DARAJA_B2C_CONSUMER_KEY and DARAJA_B2C_CONSUMER_SECRET together.",
			);
		const payoutInitiator = payoutCredentials ?? primaryInitiator;
		if (!payoutInitiator)
			throw new TypeError(
				"Set the Daraja initiator name and credentials for payouts.",
			);
		if (b2cShortCode && normalizeShortCode(b2cShortCode) !== businessShortCode)
			throw new TypeError(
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
	const client = createClient({
		settings: () => settings,
		callbackURL: () => callbackUrl.href,
		publicBaseURL: () => callbackUrl.origin,
		request,
		markRequestNotSent,
		now: () => new Date(),
	});

	return {
		client,
		account,
		settings,
		checkCredentials,
		sendFailure,
		callbackSourceIps,
		paybill,
	};
}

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
