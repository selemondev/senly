import type { Currency } from "@senly/shared";
import * as z from "zod";

import type { PaymentProviderAdapter } from "@/core/payments/contract";
import { openSecret } from "@/core/security/secret-box";
import { importPeer } from "@/core/utils/optional-package";

import { networkVariables } from "./activation";
import type { createDarajaTwin, DarajaTwinInput } from "./daraja/twin";
import { invalidVariable } from "./reasons";
import {
	EVM_CATALOG_NETWORKS,
	EVM_CATALOG_VARIABLES,
	SOLANA_CATALOG_NETWORKS,
	SOLANA_CATALOG_PEERS,
	SOLANA_CATALOG_VARIABLES,
	TRON_CATALOG_NETWORKS,
	TRON_CATALOG_VARIABLES,
} from "./stablecoins/catalog";
import type { EvmTwinInput } from "./stablecoins/evm/twin";
import type { SolanaTwinInput } from "./stablecoins/solana/twin";
import type { TronTwinInput } from "./stablecoins/tron/twin";
import type {
	Catalog,
	CatalogEntry,
	CatalogNetwork,
	EnvSnapshot,
	InstanceMode,
	ProviderDescription,
	Requirement,
	ValidationContext,
	VariableGroup,
	VariableIssue,
} from "./types";

const SANDBOX_SHORT_CODE = "174379";
const SANDBOX_PASS_KEY =
	"bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919";

const DARAJA_ENVIRONMENTS = ["sandbox", "production"] as const;

type DarajaEnvironment = (typeof DARAJA_ENVIRONMENTS)[number];

export const envText = (env: EnvSnapshot, name: string): string | undefined =>
	env[name]?.trim() || undefined;

const text = envText;

const all = (...variables: string[]): Requirement => ({
	kind: "all",
	variables,
});

const oneOf = (...variables: string[]): Requirement => ({
	kind: "one_of",
	variables,
});

const nodeEnvMode = (env: EnvSnapshot): InstanceMode => {
	const nodeEnv = env.NODE_ENV ?? "";
	return nodeEnv === "development" || nodeEnv === "dev" || nodeEnv === "test"
		? "test"
		: "live";
};

const configuredEnvironment = (
	env: EnvSnapshot,
): DarajaEnvironment | undefined => {
	const value = text(env, "DARAJA_ENVIRONMENT");
	return DARAJA_ENVIRONMENTS.find((environment) => environment === value);
};

export const darajaMode = (env: EnvSnapshot): InstanceMode => {
	const environment = configuredEnvironment(env);
	if (environment === undefined) return nodeEnvMode(env);
	return environment === "production" ? "live" : "test";
};

const HTTPS_URL = /^https:\/\//i;

const callbackBaseIssue = (
	env: EnvSnapshot,
	context: ValidationContext,
): VariableIssue | null => {
	if (nodeEnvMode(env) !== "live") return null;
	const baseURL = context.baseURL?.trim();
	if (baseURL) {
		return HTTPS_URL.test(baseURL)
			? null
			: invalidVariable("baseURL", "CALLBACK_URL_NOT_HTTPS");
	}
	const senlyURL = text(env, "SENLY_URL");
	if (senlyURL === undefined) {
		return { kind: "missing_variable", variable: "SENLY_URL" };
	}
	return HTTPS_URL.test(senlyURL)
		? null
		: invalidVariable("SENLY_URL", "CALLBACK_URL_NOT_HTTPS");
};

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

const TILL_NUMBER = /^\d{5,10}$/;

const MAX_CALLBACK_SOURCE_IPS = 50;

const DARAJA_TRANSACTION_TYPES = ["paybill", "till"] as const;

const listedCallbackSourceIps = (env: EnvSnapshot): readonly string[] =>
	(text(env, "DARAJA_CALLBACK_SOURCE_IPS") ?? "")
		.split(",")
		.map((address) => address.trim())
		.filter((address) => address !== "");

const isValidCallbackSourceIpList = (addresses: readonly string[]) =>
	addresses.length <= MAX_CALLBACK_SOURCE_IPS &&
	addresses.every(isCanonicalIpv4);

const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;

const LOCAL_SANDBOX_SOURCE_IPS = ["127.0.0.1", "::1"] as const;

export const darajaApiUrlOverride = (env: EnvSnapshot): string | undefined => {
	const value = text(env, "DARAJA_API_URL");
	if (value === undefined || !URL.canParse(value)) return undefined;
	const url = new URL(value);
	if (
		!/^https?:$/.test(url.protocol) ||
		url.username !== "" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== ""
	) {
		return undefined;
	}
	return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
};

const isLocalApiUrl = (apiUrl: string): boolean => {
	const url = new URL(apiUrl);
	return url.protocol === "http:" || LOOPBACK_HOST.test(url.hostname);
};

export const darajaUsesLocalSandbox = (env: EnvSnapshot): boolean => {
	const apiUrl = darajaApiUrlOverride(env);
	return (
		apiUrl !== undefined &&
		darajaMode(env) !== "live" &&
		LOOPBACK_HOST.test(new URL(apiUrl).hostname)
	);
};

export const darajaCallbackSourceIps = (
	env: EnvSnapshot,
): readonly string[] => {
	const listed = listedCallbackSourceIps(env);
	const addresses = isValidCallbackSourceIpList(listed) ? listed : [];
	return darajaUsesLocalSandbox(env)
		? [...addresses, ...LOCAL_SANDBOX_SOURCE_IPS]
		: addresses;
};

const apiUrlIssues = (env: EnvSnapshot): VariableIssue[] => {
	if (text(env, "DARAJA_API_URL") === undefined) return [];
	const apiUrl = darajaApiUrlOverride(env);
	if (apiUrl === undefined) {
		return [invalidVariable("DARAJA_API_URL", "DARAJA_API_URL_INVALID")];
	}
	return darajaMode(env) === "live" && isLocalApiUrl(apiUrl)
		? [invalidVariable("DARAJA_API_URL", "DARAJA_API_URL_LOCAL_IN_PRODUCTION")]
		: [];
};

const stkSettingIssues = (env: EnvSnapshot): VariableIssue[] => {
	const issues: VariableIssue[] = [];
	const transactionType = text(env, "DARAJA_TRANSACTION_TYPE");
	if (
		transactionType !== undefined &&
		!DARAJA_TRANSACTION_TYPES.some((type) => type === transactionType)
	) {
		issues.push(
			invalidVariable(
				"DARAJA_TRANSACTION_TYPE",
				"DARAJA_TRANSACTION_TYPE_UNKNOWN",
			),
		);
	}
	if (
		transactionType === "till" &&
		!TILL_NUMBER.test(text(env, "DARAJA_TILL_NUMBER") ?? "")
	) {
		issues.push(
			invalidVariable("DARAJA_TILL_NUMBER", "DARAJA_TILL_NUMBER_INVALID"),
		);
	}
	if (!isValidCallbackSourceIpList(listedCallbackSourceIps(env))) {
		issues.push(
			invalidVariable(
				"DARAJA_CALLBACK_SOURCE_IPS",
				"DARAJA_CALLBACK_SOURCE_IPS_INVALID",
			),
		);
	}
	return issues;
};

const validateDaraja = (
	env: EnvSnapshot,
	context: ValidationContext,
): VariableIssue[] => {
	const issues: VariableIssue[] = [
		...stkSettingIssues(env),
		...apiUrlIssues(env),
	];
	const environment = configuredEnvironment(env);
	if (text(env, "DARAJA_ENVIRONMENT") !== undefined && !environment) {
		issues.push(
			invalidVariable("DARAJA_ENVIRONMENT", "DARAJA_ENVIRONMENT_UNKNOWN"),
		);
	}
	if (environment === "production" && nodeEnvMode(env) === "test") {
		issues.push(
			invalidVariable(
				"DARAJA_ENVIRONMENT",
				"DARAJA_PRODUCTION_HOST_OUTSIDE_PRODUCTION",
			),
		);
	}
	if (darajaMode(env) === "live") {
		if (text(env, "DARAJA_BUSINESS_SHORT_CODE") === SANDBOX_SHORT_CODE) {
			issues.push(
				invalidVariable(
					"DARAJA_BUSINESS_SHORT_CODE",
					"DARAJA_SANDBOX_SHORT_CODE_IN_PRODUCTION",
				),
			);
		}
		if (text(env, "DARAJA_PASS_KEY") === SANDBOX_PASS_KEY) {
			issues.push(
				invalidVariable(
					"DARAJA_PASS_KEY",
					"DARAJA_SANDBOX_PASS_KEY_IN_PRODUCTION",
				),
			);
		}
	}
	const callbackBase = callbackBaseIssue(env, context);
	if (callbackBase) issues.push(callbackBase);
	return issues;
};

const SECRET_VARIABLES = [
	"DARAJA_CONSUMER_KEY",
	"DARAJA_CONSUMER_SECRET",
	"DARAJA_PASS_KEY",
	"DARAJA_INITIATOR_NAME",
	"DARAJA_SECURITY_CREDENTIAL",
	"DARAJA_INITIATOR_PASSWORD",
	"DARAJA_B2C_CONSUMER_KEY",
	"DARAJA_B2C_CONSUMER_SECRET",
	"DARAJA_B2C_INITIATOR_NAME",
	"DARAJA_B2C_SECURITY_CREDENTIAL",
	"DARAJA_B2C_INITIATOR_PASSWORD",
	"DARAJA_PULL_NOMINATED_NUMBER",
	"DARAJA_CALLBACK_TOKEN_SECRET",
] as const;

const PUBLIC_VARIABLES = [
	"DARAJA_BUSINESS_SHORT_CODE",
	"DARAJA_B2C_SHORT_CODE",
	"DARAJA_PULL_LOOKBACK_HOURS",
	"DARAJA_ENVIRONMENT",
	"DARAJA_API_URL",
	"DARAJA_TRANSACTION_TYPE",
	"DARAJA_TILL_NUMBER",
	"DARAJA_CALLBACK_SOURCE_IPS",
	"SENLY_URL",
] as const;

export const DARAJA_COLLECT_GROUP: VariableGroup = {
	name: "collect",
	port: "collect",
	warnWhenUnset: false,
	requirements: [
		all(
			"DARAJA_CONSUMER_KEY",
			"DARAJA_CONSUMER_SECRET",
			"DARAJA_BUSINESS_SHORT_CODE",
			"DARAJA_PASS_KEY",
		),
	],
};

export const DARAJA_REFUND_GROUP: VariableGroup = {
	name: "refund",
	port: "refund",
	warnWhenUnset: true,
	requirements: [
		all("DARAJA_INITIATOR_NAME"),
		oneOf("DARAJA_SECURITY_CREDENTIAL", "DARAJA_INITIATOR_PASSWORD"),
	],
};

export const DARAJA_PAYOUT_GROUP: VariableGroup = {
	name: "payout",
	port: "payout",
	warnWhenUnset: false,
	requirements: [
		{
			kind: "fallback",
			prefer: [all("DARAJA_B2C_CONSUMER_KEY", "DARAJA_B2C_CONSUMER_SECRET")],
			otherwise: [all("DARAJA_CONSUMER_KEY", "DARAJA_CONSUMER_SECRET")],
		},
		{
			kind: "fallback",
			prefer: [all("DARAJA_B2C_SHORT_CODE")],
			otherwise: [all("DARAJA_BUSINESS_SHORT_CODE")],
		},
		{
			kind: "fallback",
			prefer: [
				all("DARAJA_B2C_INITIATOR_NAME"),
				oneOf(
					"DARAJA_B2C_SECURITY_CREDENTIAL",
					"DARAJA_B2C_INITIATOR_PASSWORD",
				),
			],
			otherwise: [
				all("DARAJA_INITIATOR_NAME"),
				oneOf("DARAJA_SECURITY_CREDENTIAL", "DARAJA_INITIATOR_PASSWORD"),
			],
		},
	],
};

export const DARAJA_CATALOG_NETWORK: CatalogNetwork = {
	id: "mpesa",
	slug: "mpesa",
	name: "M-PESA",
	flow: "PUSH_PROMPT",
	assets: [{ symbol: "KES", unit: "KES" }],
	assetSelection: false,
	receivingAccountVariable: "DARAJA_BUSINESS_SHORT_CODE",
	mode: darajaMode,
	required: DARAJA_COLLECT_GROUP,
	optional: [DARAJA_REFUND_GROUP, DARAJA_PAYOUT_GROUP],
	validate: validateDaraja,
};

type DarajaTwinAdapter = ReturnType<typeof createDarajaTwin>;

export const darajaCatalogEntry: CatalogEntry<
	DarajaTwinInput,
	DarajaTwinAdapter
> & {
	readonly twin: (input: DarajaTwinInput) => Promise<DarajaTwinAdapter>;
} = {
	key: "daraja",
	name: "M-PESA",
	adapterId: "DARAJA",
	browserTransports: [],
	variables: [
		...SECRET_VARIABLES.map((name) => ({ name, secret: true })),
		...PUBLIC_VARIABLES.map((name) => ({ name, secret: false })),
	],
	peers: [],
	networks: [DARAJA_CATALOG_NETWORK],
	twin: async (input) => {
		const { createDarajaTwin } = await import("./daraja/twin");
		return createDarajaTwin(input);
	},
};

export const evmCatalogEntry: CatalogEntry<
	EvmTwinInput | undefined,
	PaymentProviderAdapter
> & {
	readonly twin: (input?: EvmTwinInput) => Promise<PaymentProviderAdapter>;
} = {
	key: "evm",
	name: "EVM",
	adapterId: "EVM",
	browserTransports: ["walletconnect"],
	variables: EVM_CATALOG_VARIABLES,
	peers: [
		{
			name: "viem",
			range: "^2.58.0",
			purpose: "EVM stablecoin payments",
			load: () => importPeer("viem"),
		},
	],
	networks: EVM_CATALOG_NETWORKS,
	twin: async (input) => {
		const { createEvmTwin } = await import("./stablecoins/evm/twin");
		return createEvmTwin(input);
	},
};

export const solanaCatalogEntry: CatalogEntry<
	SolanaTwinInput | undefined,
	PaymentProviderAdapter
> & {
	readonly twin: (input?: SolanaTwinInput) => Promise<PaymentProviderAdapter>;
} = {
	key: "solana",
	name: "Solana",
	adapterId: "SOLANA",
	browserTransports: ["walletconnect"],
	variables: SOLANA_CATALOG_VARIABLES,
	peers: SOLANA_CATALOG_PEERS,
	networks: SOLANA_CATALOG_NETWORKS,
	twin: async (input) => {
		const { createSolanaTwin } = await import("./stablecoins/solana/twin");
		return createSolanaTwin(input);
	},
};

export const tronCatalogEntry: CatalogEntry<
	TronTwinInput | undefined,
	PaymentProviderAdapter
> & {
	readonly twin: (input?: TronTwinInput) => Promise<PaymentProviderAdapter>;
} = {
	key: "tron",
	name: "Tron",
	adapterId: "TRON",
	browserTransports: [],
	variables: TRON_CATALOG_VARIABLES,
	peers: [],
	networks: TRON_CATALOG_NETWORKS,
	twin: async (input) => {
		const { createTronTwin } = await import("./stablecoins/tron/twin");
		return createTronTwin(input);
	},
};

export const RESERVED_PROVIDER_SLUGS: readonly string[] = [
	"URL",
	"TUNNEL",
	"TELEMETRY",
	"STUDIO",
	"RUNTIME",
	"RELAY",
	"VERSION",
	"INTROSPECT",
	"WEBHOOK",
	"INTAKE",
	"X402",
	"STABLECOIN",
	"WALLETCONNECT",
	"FX",
];

export const PROVIDER_CATALOG: Catalog = [
	darajaCatalogEntry,
	evmCatalogEntry,
	solanaCatalogEntry,
	tronCatalogEntry,
];

export interface LoadedPeerModule {
	readonly __loadedPeerModule?: never;
}

const peerModuleSchema = z.looseObject({});

export const loadCatalogPeer = async (
	providerKey: string,
	catalog: Catalog = PROVIDER_CATALOG,
	peerName?: string,
): Promise<LoadedPeerModule | null> => {
	const entry = catalog.find((candidate) => candidate.key === providerKey);
	const peer =
		peerName === undefined
			? entry?.peers[0]
			: entry?.peers.find((candidate) => candidate.name === peerName);
	if (peer === undefined) return null;
	const parsed = peerModuleSchema.safeParse(await peer.load());
	// SAFETY: peerModuleSchema verified the loaded ESM namespace is a non-null object.
	return parsed.success ? (parsed.data as LoadedPeerModule) : null;
};

export const currencySupportsPushPrompt = (
	currency: string,
	catalog: Catalog = PROVIDER_CATALOG,
): boolean =>
	catalog.some((entry) =>
		entry.networks.some(
			(network) =>
				network.flow === "PUSH_PROMPT" &&
				network.assets.some((asset) => asset.unit === currency),
		),
	);

export type LegacyProviderJobRole =
	| "confirmation_verify"
	| "receipt_verify"
	| "prompt_charge_check";

export interface UnsealedConfirmation {
	transactionId: string;
	transactionTime: string;
	recordedAtSeconds: number;
	amount: number;
	receiverAccountId: string;
	paymentReference: string;
	payerPhoneNumber: string | null;
	payerFirstName: string | null;
	payerMiddleName: string | null;
	payerLastName: string | null;
}

export interface LegacyProviderQueueSpec {
	readonly providerId: string;
	readonly networkId: string;
	readonly assetId: string;
	readonly currency: Currency;
	readonly jobRoles: Readonly<Record<string, LegacyProviderJobRole>>;
	readonly redisScanPatterns: readonly string[];
	readonly mapRedisKey: (key: string) => string | null;
	readonly unsealConfirmation: (
		rawPayloadJson: string,
		instanceSecret: string,
		fallbackNowMs: number,
		logger?: {
			warn: (
				message: string,
				fields?: { transactionId?: string; error?: { message: string } },
			) => void;
		},
	) => UnsealedConfirmation | null;
}

const DARAJA_LEGACY_JOB_ROLES = {
	c2b_confirmation_verification: "confirmation_verify",
	c2b_transaction_status_verification: "confirmation_verify",
	c2b_held_confirmation: "confirmation_verify",
	stk_receipt_verification: "receipt_verify",
	stk_prompt_charge_check: "prompt_charge_check",
} as const satisfies Readonly<Record<string, LegacyProviderJobRole>>;

const DARAJA_REDIS_COPY_PREFIXES = [
	"daraja:issued_request:",
	"daraja:txn_status_query:",
	"daraja:retired_reversal_request:",
	"daraja:stk_receipt_contradicted:",
	"daraja:c2b_contradicted:",
	"daraja:c2b_conflicting:",
	"daraja:oauth:",
	"daraja:account_balance:",
] as const;

const DARAJA_REDIS_SKIP_PREFIXES = [
	"daraja:c2b_validation_binding:",
	"daraja:c2b_confirmation_binding:",
] as const;

export const darajaCacheKeyForLegacy = (key: string): string | null => {
	const prefixIdx = key.indexOf("daraja:");
	if (prefixIdx === -1) return null;
	const leading = key.slice(0, prefixIdx);
	const bare = key.slice(prefixIdx);
	if (DARAJA_REDIS_SKIP_PREFIXES.some((skipped) => bare.startsWith(skipped))) {
		return null;
	}
	if (!DARAJA_REDIS_COPY_PREFIXES.some((allowed) => bare.startsWith(allowed))) {
		return null;
	}
	return `${leading}provider:${bare}`;
};

const legacyAmountSchema = z.union([
	z
		.number()
		.refine(Number.isFinite)
		.transform((value) => Math.round(value)),
	z
		.string()
		.transform((value) => Number(value))
		.refine(Number.isFinite)
		.transform((value) => Math.round(value * 100)),
]);

const parseLegacyAmountToMinor = (raw: number | string | undefined): number => {
	const parsed = legacyAmountSchema.safeParse(raw);
	return parsed.success ? parsed.data : 0;
};

const legacyConfirmationInnerSchema = z.object({
	TransID: z.string().optional(),
	TransTime: z.string().optional(),
	TransAmount: z.union([z.number(), z.string()]).optional(),
	BusinessShortCode: z.string().optional(),
	BillRefNumber: z.string().optional(),
	MSISDN: z.string().optional(),
	msisdn_sealed: z.string().optional(),
	FirstName: z.string().optional(),
	MiddleName: z.string().optional(),
	LastName: z.string().optional(),
});

const legacyConfirmationDataSchema = z.object({
	confirmation: legacyConfirmationInnerSchema.optional(),
	transaction_id: z.string().optional(),
	transaction_time: z.string().optional(),
	amount: z.union([z.number(), z.string()]).optional(),
	business_short_code: z.string().optional(),
	bill_ref_number: z.string().optional(),
});

const parseDarajaDigitsTimestamp = (timestamp: string): number | null => {
	if (!/^\d{14}$/.test(timestamp)) return null;
	const year = Number(timestamp.slice(0, 4));
	const month = Number(timestamp.slice(4, 6)) - 1;
	const day = Number(timestamp.slice(6, 8));
	const hour = Number(timestamp.slice(8, 10));
	const minute = Number(timestamp.slice(10, 12));
	const second = Number(timestamp.slice(12, 14));
	const ms = Date.UTC(year, month, day, hour - 3, minute, second);
	return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};

const toLegacyRecordedSeconds = (
	timestamp: string,
	fallbackNowMs: number,
): number => {
	const digits = parseDarajaDigitsTimestamp(timestamp);
	if (digits !== null) return digits;
	const iso = Date.parse(timestamp);
	if (Number.isFinite(iso)) return Math.floor(iso / 1000);
	return Math.floor(fallbackNowMs / 1000);
};

const nonEmptyOrNull = (value: string | undefined): string | null =>
	value && value !== "" ? value : null;

const darajaLegacyQueueSpec: LegacyProviderQueueSpec = {
	providerId: "DARAJA",
	networkId: DARAJA_CATALOG_NETWORK.id,
	assetId: "KES",
	// SAFETY: Daraja catalog asset unit is always a supported Currency code.
	currency: DARAJA_CATALOG_NETWORK.assets[0]!.unit as Currency,
	jobRoles: DARAJA_LEGACY_JOB_ROLES,
	redisScanPatterns: ["*daraja:*"],
	mapRedisKey: darajaCacheKeyForLegacy,
	unsealConfirmation: (
		rawPayloadJson,
		instanceSecret,
		fallbackNowMs,
		logger,
	) => {
		let decoded: ReturnType<typeof JSON.parse>;
		try {
			decoded = JSON.parse(rawPayloadJson);
		} catch {
			return null;
		}
		const parsed = legacyConfirmationDataSchema.safeParse(decoded);
		if (!parsed.success) return null;
		const payload = parsed.data;
		const conf = payload.confirmation;
		if (conf) {
			let payerPhone = nonEmptyOrNull(conf.MSISDN);
			if (conf.msisdn_sealed && conf.msisdn_sealed !== "") {
				try {
					payerPhone = openSecret(conf.msisdn_sealed, instanceSecret);
				} catch (error) {
					logger?.warn(
						"Legacy confirmation payer could not be unsealed with the current instance secret",
						{
							transactionId: conf.TransID,
							error: {
								message: error instanceof Error ? error.message : String(error),
							},
						},
					);
					payerPhone = null;
				}
			}
			const transactionId =
				nonEmptyOrNull(payload.transaction_id) ?? nonEmptyOrNull(conf.TransID);
			if (!transactionId) return null;
			const transactionTime = conf.TransTime ?? "";
			return {
				transactionId,
				transactionTime,
				recordedAtSeconds: toLegacyRecordedSeconds(
					transactionTime,
					fallbackNowMs,
				),
				amount: parseLegacyAmountToMinor(conf.TransAmount),
				receiverAccountId: conf.BusinessShortCode ?? "",
				paymentReference: nonEmptyOrNull(conf.BillRefNumber) ?? transactionId,
				payerPhoneNumber: payerPhone,
				payerFirstName: nonEmptyOrNull(conf.FirstName),
				payerMiddleName: nonEmptyOrNull(conf.MiddleName),
				payerLastName: nonEmptyOrNull(conf.LastName),
			};
		}

		const transactionId = nonEmptyOrNull(payload.transaction_id);
		if (!transactionId) return null;
		const transactionTime = payload.transaction_time ?? "";
		return {
			transactionId,
			transactionTime,
			recordedAtSeconds: toLegacyRecordedSeconds(
				transactionTime,
				fallbackNowMs,
			),
			amount: parseLegacyAmountToMinor(payload.amount),
			receiverAccountId: payload.business_short_code ?? "",
			paymentReference:
				nonEmptyOrNull(payload.bill_ref_number) ?? transactionId,
			payerPhoneNumber: null,
			payerFirstName: null,
			payerMiddleName: null,
			payerLastName: null,
		};
	},
};

export const LEGACY_PROVIDER_QUEUE_SPECS: readonly LegacyProviderQueueSpec[] = [
	darajaLegacyQueueSpec,
];

export const ALL_LEGACY_PROVIDER_JOB_TYPES: readonly string[] =
	LEGACY_PROVIDER_QUEUE_SPECS.flatMap((spec) => Object.keys(spec.jobRoles));

/** Lists every payment provider Senly can activate: its networks, environment variable names with their secret marks, and optional packages. */
export const describeProviders = (): readonly ProviderDescription[] =>
	PROVIDER_CATALOG.map((entry) => ({
		key: entry.key,
		name: entry.name,
		adapterId: entry.adapterId,
		browserTransports: [...entry.browserTransports],
		variables: entry.variables.map(({ name, secret, summary }) =>
			summary === undefined ? { name, secret } : { name, secret, summary },
		),
		packages: entry.peers.map(({ name, range }) => ({ name, range })),
		networks: entry.networks.map((network) => {
			const described: ProviderDescription["networks"][number] = {
				id: network.id,
				slug: network.slug,
				name: network.name,
				receivingAccountVariable: network.receivingAccountVariable,
				assets: network.assets.map(({ symbol, unit }) => ({ symbol, unit })),
				variables: [...new Set(networkVariables(network))],
			};
			if (network.local === true) described.local = true;
			return described;
		}),
	}));
