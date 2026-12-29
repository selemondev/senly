import { Buffer } from "node:buffer";

export const DARAJA_PROVIDER_ID = "daraja";

export const SANDBOX_SHORT_CODE = "174379";
export const SANDBOX_PASS_KEY =
	"bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919";

export function localSandboxUrl(value?: string) {
	const url = value && URL.parse(value);
	if (
		!url ||
		!["http:", "https:"].includes(url.protocol) ||
		!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.pathname !== "/"
	)
		return;
	return url.origin;
}

export type DarajaEnvironment = "sandbox" | "production";

export const DARAJA_HOSTS: Record<DarajaEnvironment, string> = {
	sandbox: "https://sandbox.safaricom.co.ke",
	production: "https://api.safaricom.co.ke",
};

export type DarajaStkTarget =
	| { transactionType: "paybill" }
	| { transactionType: "till"; tillNumber: string };

export interface DarajaInitiator {
	name: string;
	securityCredential: string | undefined;
	password: string | undefined;
}

export interface DarajaCollectSettings {
	consumerKey: string;
	consumerSecret: string;
	businessShortCode: string;
	passKey: string;
}

export interface DarajaPayoutSettings {
	tokenApp: DarajaApp;
	consumerKey: string;
	consumerSecret: string;
	shortCode: string;
	initiator: DarajaInitiator;
}

export interface DarajaSettings {
	environment: DarajaEnvironment;
	apiUrl?: string;
	stkTarget: DarajaStkTarget;
	callbackSourceIps: readonly string[];
	callbackTokenSecret: string | undefined;
	collect: DarajaCollectSettings;
	refund?: { initiator: DarajaInitiator };
	payout?: DarajaPayoutSettings;
	balance?: { initiator: DarajaInitiator };
	pull?: { nominatedNumber: string; lookbackHours: number };
}

const isCanonicalIpv4 = (value: string): boolean => {
	const octets = value.split(".");
	return (
		octets.length === 4 &&
		octets.every(
			(octet) =>
				/^\d{1,3}$/.test(octet) &&
				String(Number(octet)) === octet &&
				Number(octet) <= 255,
		)
	);
};

export const TILL_NUMBER = /^\d{5,10}$/;

const MAX_CALLBACK_SOURCE_IPS = 50;

export const DARAJA_TRANSACTION_TYPES = ["paybill", "till"] as const;

export const parseCallbackSourceIps = (
	value: string | undefined,
): readonly string[] =>
	(value ?? "")
		.split(",")
		.map((address) => address.trim())
		.filter((address) => address !== "");

export const isValidCallbackSourceIpList = (addresses: readonly string[]) =>
	addresses.length <= MAX_CALLBACK_SOURCE_IPS &&
	addresses.every(isCanonicalIpv4);

export const DARAJA_APPS = ["primary", "b2c"] as const;

export type DarajaApp = (typeof DARAJA_APPS)[number];

export const darajaTokenApp = (
	settings: DarajaSettings,
	app: DarajaApp,
): DarajaApp =>
	app === "b2c" && settings.payout?.tokenApp === "b2c" ? "b2c" : "primary";

export const darajaConsumerCredentials = (
	settings: DarajaSettings,
	app: DarajaApp,
): { key: string; secret: string } =>
	darajaTokenApp(settings, app) === "b2c" && settings.payout !== undefined
		? {
				key: settings.payout.consumerKey,
				secret: settings.payout.consumerSecret,
			}
		: {
				key: settings.collect.consumerKey,
				secret: settings.collect.consumerSecret,
			};

export const darajaAppShortCode = (
	settings: DarajaSettings,
	app: DarajaApp,
): string =>
	app === "b2c"
		? (settings.payout?.shortCode ?? settings.collect.businessShortCode)
		: settings.collect.businessShortCode;

export const darajaInitiator = (
	settings: DarajaSettings,
	app: DarajaApp,
): DarajaInitiator | undefined =>
	app === "b2c" ? settings.payout?.initiator : settings.refund?.initiator;

export const generatePassword = (
	collect: Pick<DarajaCollectSettings, "businessShortCode" | "passKey">,
	timestamp: string,
): string =>
	Buffer.from(
		`${collect.businessShortCode}${collect.passKey}${timestamp}`,
	).toString("base64");
