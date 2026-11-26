import { networkVariables } from "./activation";
import type { createDarajaTwin, DarajaTwinInput } from "./daraja/twin";
import { invalidVariable } from "./reasons";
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

export const darajaCallbackSourceIps = (
	env: EnvSnapshot,
): readonly string[] => {
	const addresses = listedCallbackSourceIps(env);
	return isValidCallbackSourceIpList(addresses) ? addresses : [];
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
	const issues: VariableIssue[] = stkSettingIssues(env);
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

export const PROVIDER_CATALOG: Catalog = [darajaCatalogEntry];

/** Lists every payment provider Senly can activate: its networks, environment variable names with their secret marks, and optional packages. */
export const describeProviders = (): readonly ProviderDescription[] =>
	PROVIDER_CATALOG.map((entry) => ({
		key: entry.key,
		name: entry.name,
		adapterId: entry.adapterId,
		browserTransports: [...entry.browserTransports],
		variables: entry.variables.map(({ name, secret }) => ({ name, secret })),
		packages: entry.peers.map(({ name, range }) => ({ name, range })),
		networks: entry.networks.map((network) => ({
			id: network.id,
			slug: network.slug,
			name: network.name,
			assets: network.assets.map(({ symbol, unit }) => ({ symbol, unit })),
			variables: [...new Set(networkVariables(network))],
		})),
	}));
