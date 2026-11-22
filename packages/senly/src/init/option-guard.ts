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
	secret: true,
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
	testClocks: true,
	billingTimeZone: true,
	subscriptions: true,
	promptLimits: true,
	dunning: true,
	telemetry: true,
	tracing: true,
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

const envNameFor = (names: readonly string[]) =>
	names
		.join("_")
		.replaceAll(/([a-z0-9])([A-Z])/g, "$1_$2")
		.replaceAll(/[^A-Za-z0-9]+/g, "_")
		.toUpperCase();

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
				env: envNameFor(path.names),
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

export const guardSenlyOptions = (options: SenlyOptions) => {
	const seen = new WeakSet<object>([options]);
	let secretOption = false;
	for (const [key, value] of Object.entries(options)) {
		if (key === "daraja") {
			throw new SecretInOptionsError({
				path: key,
				reason: "unknown_option",
				env: "DARAJA_TRANSACTION_TYPE, DARAJA_TILL_NUMBER and DARAJA_CALLBACK_SOURCE_IPS",
			});
		}
		if (!Object.hasOwn(KNOWN_OPTIONS, key)) {
			const secretName = isSecretName(key);
			throw new SecretInOptionsError({
				path: key,
				reason: secretName ? "secret_name" : "unknown_option",
				env: secretName ? envNameFor([key]) : null,
			});
		}
		if (key === "secret") {
			secretOption = value !== undefined;
			continue;
		}
		if (Object.hasOwn(MERCHANT_BUILT_OPTIONS, key)) continue;
		inspectValue(value, { display: key, names: [key] }, seen);
	}
	return { secretOption };
};
