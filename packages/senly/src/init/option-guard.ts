import { SecretInOptionsError } from "@senly/errors";
import * as z from "zod";

import type { SenlyOptions } from "../types/init";

const environmentField = z.strictObject({
	name: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
	secret: z.boolean(),
	optional: z.boolean(),
});

const KNOWN_OPTIONS = {
	providers: true,
	mode: true,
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
	sms: true,
	emailWriters: true,
	smsWriters: true,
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
	customerPortal: true,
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
	sms: true,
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

const normalizeName = (key: string) =>
	key.toLowerCase().replaceAll(/[_-]/g, "");

const isSecretName = (key: string) => {
	const normalized = normalizeName(key);
	return SECRET_NAME_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
};

const hasUserinfo = (value: string) => {
	if (!value.includes("@") || !URL.canParse(value)) return false;
	const url = new URL(value);
	return url.username !== "" || url.password !== "";
};

const ENV_FOR_SECRET_NAME = new Map([
	["webhooksecret", "SENLY_SECRET"],
	["facilitatorurl", "SENLY_X402_FACILITATOR_URL"],
	["facilitatortoken", "SENLY_X402_FACILITATOR_TOKEN"],
]);

const envNameFor = (key: string, providers: SenlyOptions["providers"]) => {
	const normalized = normalizeName(key);
	const builtIn = ENV_FOR_SECRET_NAME.get(normalized);
	if (builtIn) return builtIn;
	let found: string | null = null;
	for (const provider of Object.values(providers ?? {})) {
		for (const [name, field] of Object.entries(provider?.config ?? {})) {
			if (normalizeName(name) !== normalized) continue;
			const parsed = environmentField.safeParse(field);
			if (!parsed.success || !parsed.data.secret) continue;
			if (found && found !== parsed.data.name) return null;
			found = parsed.data.name;
		}
	}
	return found;
};

type OptionPath = { display: string; name: string };

// STRUCTURAL: the guard walks merchant-written options before any schema has parsed them.
const inspectValue = (
	value: unknown,
	path: OptionPath,
	seen: WeakSet<object>,
	providers: SenlyOptions["providers"],
): void => {
	if (value !== undefined && isSecretName(path.name)) {
		throw new SecretInOptionsError({
			path: path.display,
			reason: "secret_name",
			env: envNameFor(path.name, providers),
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
				{ display: `${path.display}[${index}]`, name: path.name },
				seen,
				providers,
			);
		});
		return;
	}
	const prototype = Object.getPrototypeOf(container);
	if (prototype !== Object.prototype && prototype !== null) return;
	for (const [key, child] of Object.entries(container)) {
		inspectValue(
			child,
			{ display: `${path.display}.${key}`, name: key },
			seen,
			providers,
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
				env: "SENLY_SECRET",
			});
		}
		if (!Object.hasOwn(KNOWN_OPTIONS, key)) {
			const secretName = isSecretName(key);
			if (!secretName)
				inspectValue(
					value,
					{ display: key, name: key },
					seen,
					options.providers,
				);
			throw new SecretInOptionsError({
				path: key,
				reason: secretName ? "secret_name" : "unknown_option",
				env: secretName ? envNameFor(key, options.providers) : null,
			});
		}
		if (key === "providers" && options.providers) {
			for (const [registration, provider] of Object.entries(
				options.providers,
			)) {
				if (!provider) continue;
				const path = Array.isArray(options.providers)
					? `providers[${registration}]`
					: `providers.${registration}`;
				const { config, ...definition } = provider;
				inspectValue(
					definition,
					{ display: path, name: key },
					seen,
					options.providers,
				);
				for (const [name, field] of Object.entries(config ?? {})) {
					if (!environmentField.safeParse(field).success)
						throw new SecretInOptionsError({
							path: `${path}.config.${name}`,
							reason: "secret_name",
							env: null,
						});
				}
			}
			continue;
		}
		if (Object.hasOwn(MERCHANT_BUILT_OPTIONS, key)) continue;
		inspectValue(value, { display: key, name: key }, seen, options.providers);
	}
};
