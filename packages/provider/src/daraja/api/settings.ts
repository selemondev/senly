import { Buffer } from "node:buffer";

export const SHORT_CODE = /^\d{5,9}$/;

export const PROVIDER_ID = "daraja";

export const INVALID_TOKEN = {
	c2b: "400.003.01",
	balance: "401.002.01",
	stkAndReversal: "404.001.03",
	pull: "401.001",
} as const;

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

export type Environment = "sandbox" | "production";

export const API_HOSTS: Record<Environment, string> = {
	sandbox: "https://sandbox.safaricom.co.ke",
	production: "https://api.safaricom.co.ke",
};

export type StkTarget =
	| { transactionType: "paybill" }
	| { transactionType: "till"; tillNumber: string };

export interface InitiatorCredentials {
	name: string;
	securityCredential: string | undefined;
	password: string | undefined;
}

export interface CollectionSettings {
	consumerKey: string;
	consumerSecret: string;
	businessShortCode: string;
	passKey: string;
}

export interface PayoutSettings {
	tokenApp: Application;
	consumerKey: string;
	consumerSecret: string;
	shortCode: string;
	initiator: InitiatorCredentials;
}

export interface ConnectionSettings {
	environment: Environment;
	apiUrl?: string;
	stkTarget: StkTarget;
	callbackSourceIps: readonly string[];
	callbackTokenSecret: string | undefined;
	collect: CollectionSettings;
	refund?: { initiator: InitiatorCredentials };
	payout?: PayoutSettings;
	balance?: { initiator: InitiatorCredentials };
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

export const TRANSACTION_TYPES = ["paybill", "till"] as const;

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

export const APPLICATIONS = ["primary", "b2c"] as const;

export type Application = (typeof APPLICATIONS)[number];

export const getTokenApp = (
	settings: ConnectionSettings,
	app: Application,
): Application =>
	app === "b2c" && settings.payout?.tokenApp === "b2c" ? "b2c" : "primary";

export const getConsumerCredentials = (
	settings: ConnectionSettings,
	app: Application,
): { key: string; secret: string } =>
	getTokenApp(settings, app) === "b2c" && settings.payout !== undefined
		? {
				key: settings.payout.consumerKey,
				secret: settings.payout.consumerSecret,
			}
		: {
				key: settings.collect.consumerKey,
				secret: settings.collect.consumerSecret,
			};

export const getAppShortCode = (
	settings: ConnectionSettings,
	app: Application,
): string =>
	app === "b2c"
		? (settings.payout?.shortCode ?? settings.collect.businessShortCode)
		: settings.collect.businessShortCode;

export const getInitiator = (
	settings: ConnectionSettings,
	app: Application,
): InitiatorCredentials | undefined =>
	app === "b2c" ? settings.payout?.initiator : settings.refund?.initiator;

export const generatePassword = (
	collect: Pick<CollectionSettings, "businessShortCode" | "passKey">,
	timestamp: string,
): string =>
	Buffer.from(
		`${collect.businessShortCode}${collect.passKey}${timestamp}`,
	).toString("base64");
