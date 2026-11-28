import { SecretInOptionsError } from "@senly/errors";

import type { SenlyOptions } from "../types/init";

const KNOWN_OPTIONS = {
	appName: true,
	baseURL: true,
	basePath: true,
	trustedIpHeaders: true,
	trustSocketAddress: true,
	trustedOrigins: true,
	rateLimit: true,
	version: true,
	logger: true,
	plugins: true,
	pluginHookTimeoutMs: true,
	database: true,
	redis: true,
	queueConnection: true,
	queues: true,
	webhooks: true,
	retention: true,
	email: true,
	emailWriters: true,
	storage: true,
	discounts: true,
	tax: true,
	metering: true,
	invoices: true,
	payouts: true,
	screenTransfer: true,
	testClocks: true,
	billingTimeZone: true,
	subscriptions: true,
	promptLimits: true,
	dunning: true,
	telemetry: true,
	tracing: true,
	walletConnectProjectId: true,
} as const satisfies Record<keyof SenlyOptions, true>;

const MERCHANT_BUILT_OPTIONS: Partial<Record<keyof SenlyOptions, true>> = {
	database: true,
	redis: true,
	queueConnection: true,
	email: true,
	storage: true,
	plugins: true,
};

const SECRET_NAME_SUFFIXES = [
	"secret",
	"key",
	"token",
	"password",
	"passphrase",
	"credential",
	"credentials",
	"mnemonic",
	"seedphrase",
	"rpcurl",
	"rpcurls",
	"facilitatorurl",
];

const isSecretName = (key: string) => {
	const normalized = key.toLowerCase().replaceAll(/[_-]/g, "");
	return SECRET_NAME_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
};

const hasUserinfo = (value: string) => {
	if (!value.includes("@") || !URL.canParse(value)) return false;
	const url = new URL(value);
	return url.username !== "" || url.password !== "";
};

const ENV_FOR_SECRET_NAME = new Map([
	["consumerkey", "DARAJA_CONSUMER_KEY"],
	["consumersecret", "DARAJA_CONSUMER_SECRET"],
	["passkey", "DARAJA_PASS_KEY"],
	["callbacktokensecret", "DARAJA_CALLBACK_TOKEN_SECRET"],
	["securitycredential", "DARAJA_B2C_SECURITY_CREDENTIAL"],
	["initiatorpassword", "DARAJA_B2C_INITIATOR_PASSWORD"],
	["webhooksecret", "SENLY_WEBHOOK_SECRET"],
	["facilitatorurl", "SENLY_X402_FACILITATOR_URL"],
	["facilitatortoken", "SENLY_X402_FACILITATOR_TOKEN"],
]);

const envNameFor = (names: readonly string[]) =>
	ENV_FOR_SECRET_NAME.get(
		(names.at(-1) ?? "").toLowerCase().replaceAll(/[_-]/g, ""),
	) ?? null;

type OptionPath = { display: string; names: string[] };

// STRUCTURAL: the guard walks merchant-written options before any schema has parsed them.
const inspectValue = (
	value: unknown,
	path: OptionPath,
	seen: WeakSet<object>,
): void => {
	if (value !== undefined && isSecretName(path.names.at(-1) ?? "")) {
		throw new SecretInOptionsError({
			path: path.display,
			reason: "secret_name",
			env: envNameFor(path.names),
		});
	}
	const container: object = Object(value);
	if (container !== value) {
		if (value === String(value) && hasUserinfo(String(value))) {
			throw new SecretInOptionsError({
				path: path.display,
				reason: "url_userinfo",
				env: null,
			});
		}
		return;
	}
	if (seen.has(container)) return;
	seen.add(container);
	if (Array.isArray(value)) {
		value.forEach((item, index) => {
			inspectValue(
				item,
				{ display: `${path.display}[${index}]`, names: path.names },
				seen,
			);
		});
		return;
	}
	const prototype = Object.getPrototypeOf(container);
	if (prototype !== Object.prototype && prototype !== null) return;
	for (const [key, child] of Object.entries(container)) {
		inspectValue(
			child,
			{ display: `${path.display}.${key}`, names: [...path.names, key] },
			seen,
		);
	}
};

export const guardSenlyOptions = (options: SenlyOptions): void => {
	const seen = new WeakSet<object>([options]);
	for (const [key, value] of Object.entries(options)) {
		if (key === "secret") {
			throw new SecretInOptionsError({
				path: key,
				reason: "secret_name",
				env: "SENLY_WEBHOOK_SECRET",
			});
		}
		if (key === "daraja") {
			throw new SecretInOptionsError({
				path: key,
				reason: "unknown_option",
				env: [
					"DARAJA_TRANSACTION_TYPE",
					"DARAJA_TILL_NUMBER",
					"DARAJA_CALLBACK_SOURCE_IPS",
				],
			});
		}
		if (!Object.hasOwn(KNOWN_OPTIONS, key)) {
			const secretName = isSecretName(key);
			if (!secretName)
				inspectValue(value, { display: key, names: [key] }, seen);
			throw new SecretInOptionsError({
				path: key,
				reason: secretName ? "secret_name" : "unknown_option",
				env: secretName ? envNameFor([key]) : null,
			});
		}
		if (Object.hasOwn(MERCHANT_BUILT_OPTIONS, key)) continue;
		inspectValue(value, { display: key, names: [key] }, seen);
	}
};
