import type {
	CatalogEntry,
	CatalogNetwork,
	CatalogVariable,
	EnvSnapshot,
	InstanceMode,
	Requirement,
	ValidationContext,
	VariableGroup,
	VariableIssue,
} from "../../configuration/catalog";
import { invalidVariable } from "../../configuration/issues";
import {
	DARAJA_PROVIDER_ID,
	DARAJA_TRANSACTION_TYPES,
	isValidCallbackSourceIpList,
	localSandboxUrl,
	parseCallbackSourceIps,
	SANDBOX_PASS_KEY,
	SANDBOX_SHORT_CODE,
	TILL_NUMBER,
} from "../protocol";
import { darajaConfig } from "./environment";

const DARAJA_ENVIRONMENTS = ["sandbox", "production"] as const;

type DarajaEnvironment = (typeof DARAJA_ENVIRONMENTS)[number];

export const envText = (env: EnvSnapshot, name: string): string | undefined =>
	env[name]?.trim() || undefined;

const text = envText;

const all = (...variables: string[]): Requirement => ({
	type: "all",
	variables,
});

const oneOf = (...variables: string[]): Requirement => ({
	type: "one_of",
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
		return { type: "missing_variable", variable: "SENLY_URL" };
	}
	return HTTPS_URL.test(senlyURL)
		? null
		: invalidVariable("SENLY_URL", "CALLBACK_URL_NOT_HTTPS");
};

const listedCallbackSourceIps = (env: EnvSnapshot) =>
	parseCallbackSourceIps(text(env, "DARAJA_CALLBACK_SOURCE_IPS"));

const LOCAL_SANDBOX_SOURCE_IPS = ["127.0.0.1", "::1"] as const;

export const darajaApiUrlOverride = (env: EnvSnapshot) =>
	localSandboxUrl(text(env, "DARAJA_API_URL"));

export const darajaUsesLocalSandbox = (env: EnvSnapshot): boolean =>
	darajaApiUrlOverride(env) !== undefined &&
	nodeEnvMode(env) === "test" &&
	darajaMode(env) === "test";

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
	return !darajaUsesLocalSandbox(env)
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
			type: "fallback",
			prefer: [all("DARAJA_B2C_CONSUMER_KEY", "DARAJA_B2C_CONSUMER_SECRET")],
			otherwise: [all("DARAJA_CONSUMER_KEY", "DARAJA_CONSUMER_SECRET")],
		},
		{
			type: "fallback",
			prefer: [all("DARAJA_B2C_SHORT_CODE")],
			otherwise: [all("DARAJA_BUSINESS_SHORT_CODE")],
		},
		{
			type: "fallback",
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
export const DARAJA_LEGACY_SECRETS = ["DARAJA_PULL_NOMINATED_NUMBER"] as const;

const variableDetails = new Map(
	Object.entries({
		apiUrl: {
			summary: "Loopback URL of the local Daraja sandbox in test mode.",
			valueType: "url",
			publicPreview: true,
			condition: {
				accepts: (env) =>
					darajaUsesLocalSandbox({
						DARAJA_API_URL: env.DARAJA_API_URL ?? "",
						NODE_ENV: env.NODE_ENV ?? "",
						DARAJA_ENVIRONMENT: env.DARAJA_ENVIRONMENT ?? "",
					}),
				issue: "Use a loopback sandbox URL in test mode outside production.",
			},
		},
		consumerKey: { summary: "Daraja application consumer key." },
		consumerSecret: { summary: "Daraja application consumer secret." },
		businessShortCode: {
			summary: "Daraja business paybill or store shortcode.",
			publicPreview: true,
		},
		passKey: { summary: "Daraja STK Push online passkey." },
		callbackTokenSecret: {
			summary: "Signing secret for Daraja callback route tokens.",
		},
		callbackSourceIps: {
			summary: "Comma-separated source IP allowlist for Daraja callbacks.",
			publicPreview: true,
		},
		transactionType: {
			summary: "Daraja STK Push transaction type.",
			valueType: "enum",
			allowedValues: DARAJA_TRANSACTION_TYPES,
			publicPreview: true,
		},
		tillNumber: {
			summary: "Daraja buy-goods till number.",
			publicPreview: true,
		},
		initiatorName: {
			summary: "Daraja initiator username for reversals and queries.",
			valueType: "string",
		},
		initiatorPassword: {
			summary: "Daraja initiator password encrypted at runtime.",
			valueType: "string",
		},
		securityCredential: {
			summary: "Pre-encrypted Daraja security credential.",
		},
		b2cShortCode: {
			summary: "Separate Daraja shortcode used for B2C payouts.",
			publicPreview: true,
		},
		b2cConsumerKey: { summary: "Daraja B2C application consumer key." },
		b2cConsumerSecret: { summary: "Daraja B2C application consumer secret." },
		b2cInitiatorName: {
			summary: "Daraja B2C initiator username.",
			valueType: "string",
		},
		b2cInitiatorPassword: {
			summary: "Daraja B2C initiator password.",
			valueType: "string",
		},
		b2cSecurityCredential: {
			summary: "Pre-encrypted Daraja B2C security credential.",
		},
		c2bEnabled: {
			summary: "Receive Paybill confirmations for review.",
			valueType: "boolean",
			publicPreview: true,
		},
		c2bVerification: {
			summary:
				"Set to pull with DARAJA_C2B_ENABLED=true to verify Paybill receipts.",
			valueType: "enum",
			allowedValues: ["pull"],
			publicPreview: true,
			condition: {
				accepts: (env) => env.DARAJA_C2B_ENABLED?.trim() === "true",
				issue: "Set DARAJA_C2B_ENABLED=true to verify Paybill receipts.",
			},
		},
	} satisfies Record<
		keyof typeof darajaConfig,
		Omit<CatalogVariable, "name" | "secret">
	>),
);

const sandboxValues = new Map([
	[darajaConfig.businessShortCode.name, SANDBOX_SHORT_CODE],
	[darajaConfig.passKey.name, SANDBOX_PASS_KEY],
]);

export const darajaCatalogEntry: CatalogEntry & {
	key: typeof DARAJA_PROVIDER_ID;
} = {
	key: DARAJA_PROVIDER_ID,
	name: "M-PESA",
	adapterId: DARAJA_PROVIDER_ID,
	browserTransports: [],
	variables: [
		...Object.entries(darajaConfig).map(([key, field]) => ({
			...field,
			...variableDetails.get(key),
		})),
		{
			name: "DARAJA_ENVIRONMENT",
			secret: false,
			summary: "Daraja environment for M-PESA requests.",
			valueType: "enum",
			allowedValues: DARAJA_ENVIRONMENTS,
			exampleValue: "sandbox",
			publicPreview: true,
		},
		{ name: "SENLY_URL", secret: false, publicPreview: true },
	],
	template: Object.values(darajaConfig).map(({ name }) => ({
		key: name,
		value: sandboxValues.get(name) ?? "",
	})),
	peers: [],
	networks: [DARAJA_CATALOG_NETWORK],
};
