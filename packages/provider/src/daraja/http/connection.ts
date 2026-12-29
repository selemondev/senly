import { getEnvVar, isProductionEnv } from "@senly/std-env";

import type { ProviderMode, ResolvedConfig } from "../../index";
import { createDarajaClient } from "../client";
import { b2cFields, darajaConfig } from "../configuration/environment";
import type { DarajaClient } from "../contracts";
import {
	type DarajaInitiator,
	type DarajaSettings,
	isValidCallbackSourceIpList,
	localSandboxUrl,
	normalizeShortCode,
	parseCallbackSourceIps,
	SANDBOX_PASS_KEY,
	SANDBOX_SHORT_CODE,
	TILL_NUMBER,
} from "../protocol";
import { createDarajaTransport } from "./transport";

export { darajaConfig };

export interface DarajaOperation<Method extends keyof DarajaClient> {
	client: Pick<DarajaClient, Method>;
	account: string;
	secret: string;
	scope: string;
	sourceIps: readonly string[];
	sendFailure: ReturnType<typeof openDarajaClient>["sendFailure"];
}

function initiator(
	prefix: "DARAJA_" | "DARAJA_B2C_",
	name?: string,
	password?: string,
	securityCredential?: string,
): DarajaInitiator | undefined {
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
	const c2b = enabled?.trim();
	const check = verification?.trim();
	if (c2b && c2b !== "true" && c2b !== "false")
		throw new TypeError("Set DARAJA_C2B_ENABLED to true or false.");
	if (check && (check !== "pull" || c2b !== "true"))
		throw new TypeError(
			"Use DARAJA_C2B_VERIFICATION=pull with DARAJA_C2B_ENABLED=true.",
		);
	if (c2b === "true") return check === "pull" ? "pull" : "seen";
}
export function requiresHttps(read: (name: string) => string | undefined) {
	return (
		!localSandboxUrl(read(darajaConfig.apiUrl.name)) ||
		isProductionEnv() ||
		read("DARAJA_ENVIRONMENT") === "production"
	);
}

export function openDarajaClient(
	config: ResolvedConfig<typeof darajaConfig>,
	mode: ProviderMode,
	url: URL,
) {
	const apiUrl = localSandboxUrl(config.apiUrl);
	if (
		config.apiUrl &&
		(!apiUrl ||
			mode !== "test" ||
			isProductionEnv() ||
			getEnvVar("DARAJA_ENVIRONMENT") === "production")
	)
		throw new TypeError(
			"DARAJA_API_URL requires a local sandbox in test mode outside production.",
		);
	if (!apiUrl && url.protocol !== "https:")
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
	const type = config.transactionType?.trim() ?? "paybill";
	const tillNumber = config.tillNumber?.trim() ?? "";
	if (type === "till" && !TILL_NUMBER.test(tillNumber))
		throw new TypeError("Expected a 5 to 10 digit DARAJA_TILL_NUMBER.");
	const callbackSourceIps = [
		...parseCallbackSourceIps(config.callbackSourceIps),
	];
	if (!isValidCallbackSourceIpList(callbackSourceIps))
		throw new TypeError("Invalid DARAJA_CALLBACK_SOURCE_IPS.");
	if (type !== "paybill" && type !== "till")
		throw new TypeError("Expected a paybill or till.");
	if (type === "paybill" && config.tillNumber)
		throw new TypeError(
			"Set DARAJA_TRANSACTION_TYPE to till to use a till number.",
		);
	const paybill = paybillMode(config.c2bEnabled, config.c2bVerification);
	if (paybill && type !== "paybill")
		throw new TypeError("DARAJA_C2B_ENABLED requires a paybill account.");
	if (apiUrl) callbackSourceIps.push("127.0.0.1", "::1");
	const settings: DarajaSettings = {
		apiUrl,
		environment: mode === "test" ? "sandbox" : "production",
		stkTarget:
			type === "till"
				? {
						transactionType: type,
						tillNumber,
					}
				: { transactionType: type },
		callbackSourceIps,
		callbackTokenSecret: config.callbackTokenSecret,
		collect: {
			businessShortCode,
			consumerKey: config.consumerKey,
			consumerSecret: config.consumerSecret,
			passKey: config.passKey,
		},
	};
	const primary = initiator(
		"DARAJA_",
		config.initiatorName,
		config.initiatorPassword,
		config.securityCredential,
	);
	if (primary) {
		settings.refund = { initiator: primary };
		settings.balance = { initiator: primary };
	}
	const b2c = initiator(
		"DARAJA_B2C_",
		config.b2cInitiatorName,
		config.b2cInitiatorPassword,
		config.b2cSecurityCredential,
	);
	const { b2cConsumerKey, b2cConsumerSecret, b2cShortCode } = config;
	if (b2c || b2cConsumerKey || b2cConsumerSecret || b2cShortCode) {
		if (!!b2cConsumerKey !== !!b2cConsumerSecret)
			throw new TypeError(
				"Set DARAJA_B2C_CONSUMER_KEY and DARAJA_B2C_CONSUMER_SECRET together.",
			);
		const payoutInitiator = b2c ?? primary;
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
	const unsent = new WeakSet<object>();
	function markRequestNotSent(cause: unknown) {
		if (cause instanceof Object) unsent.add(cause);
	}
	function sendFailure(cause: unknown) {
		return cause instanceof Object && unsent.has(cause)
			? ({ type: "not_sent", reason: "request_not_sent" } as const)
			: ({ type: "outcome_unknown" } as const);
	}
	const client = createDarajaClient({
		settings: () => settings,
		callbackURL: () => url.href,
		publicBaseURL: () => url.origin,
		request: createDarajaTransport(settings, markRequestNotSent),
		markRequestNotSent,
		now: () => new Date(),
	});

	return { client, account, settings, sendFailure, callbackSourceIps, paybill };
}

export function enabledCallbacks(read: (name: string) => string | undefined) {
	const c2b = paybillMode(
		read(darajaConfig.c2bEnabled.name),
		read(darajaConfig.c2bVerification.name),
	);
	const payout = Object.values(b2cFields).some((field) =>
		read(field.name)?.trim(),
	);
	return [
		"stk",
		"reversal",
		...(payout ? (["payout"] as const) : []),
		...(payout || read(darajaConfig.initiatorName.name)?.trim()
			? (["balance"] as const)
			: []),
		...(c2b ? (["c2bValidation", "c2bConfirmation"] as const) : []),
	] as const;
}
