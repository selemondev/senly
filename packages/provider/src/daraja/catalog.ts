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
} from "../configuration/catalog";
import { env } from "../configuration/fields";
import { fieldCondition, invalidVariable } from "../configuration/issues";
import {
	isValidCallbackSourceIpList,
	localSandboxUrl,
	PROVIDER_ID,
	parseCallbackSourceIps,
	SANDBOX_PASS_KEY,
	SANDBOX_SHORT_CODE,
	SHORT_CODE,
	TILL_NUMBER,
	TRANSACTION_TYPES,
} from "./api/settings";

const optionalSecret = (name: string) =>
	({ ...env.secret(name), optional: true }) as const;
export const b2cFields = {
	b2cConsumerKey: optionalSecret("DARAJA_B2C_CONSUMER_KEY"),
	b2cConsumerSecret: optionalSecret("DARAJA_B2C_CONSUMER_SECRET"),
	b2cShortCode: env.optional("DARAJA_B2C_SHORT_CODE"),
	b2cInitiatorName: optionalSecret("DARAJA_B2C_INITIATOR_NAME"),
	b2cInitiatorPassword: optionalSecret("DARAJA_B2C_INITIATOR_PASSWORD"),
	b2cSecurityCredential: optionalSecret("DARAJA_B2C_SECURITY_CREDENTIAL"),
};

const templateFields = {
	apiUrl: env.optional("DARAJA_API_URL"),
	consumerKey: env.secret("DARAJA_CONSUMER_KEY"),
	consumerSecret: env.secret("DARAJA_CONSUMER_SECRET"),
	businessShortCode: env.required("DARAJA_BUSINESS_SHORT_CODE"),
	passKey: env.secret("DARAJA_PASS_KEY"),
	callbackTokenSecret: env.secret("DARAJA_CALLBACK_TOKEN_SECRET"),
	callbackSourceIps: env.optional("DARAJA_CALLBACK_SOURCE_IPS"),
	transactionType: env.optional("DARAJA_TRANSACTION_TYPE"),
	tillNumber: env.optional("DARAJA_TILL_NUMBER"),
	initiatorName: optionalSecret("DARAJA_INITIATOR_NAME"),
	initiatorPassword: optionalSecret("DARAJA_INITIATOR_PASSWORD"),
	securityCredential: optionalSecret("DARAJA_SECURITY_CREDENTIAL"),
	...b2cFields,
	c2bEnabled: env.optional("DARAJA_C2B_ENABLED"),
	c2bVerification: env.optional("DARAJA_C2B_VERIFICATION"),
};

export const configFields = {
	...templateFields,
	environment: env.optional("DARAJA_ENVIRONMENT"),
};

const ENVIRONMENTS = ["sandbox", "production"] as const;

type Environment = (typeof ENVIRONMENTS)[number];

export const envText = (env: EnvSnapshot, name: string): string | undefined =>
	env[name]?.trim() || undefined;

const requireAll = (...variables: string[]): Requirement => ({
	type: "all",
	variables,
});

const requireOneOf = (...variables: string[]): Requirement => ({
	type: "one_of",
	variables,
});

const resolveNodeEnvMode = (env: EnvSnapshot): InstanceMode => {
	const nodeEnv = env.NODE_ENV ?? "";
	return nodeEnv === "development" || nodeEnv === "dev" || nodeEnv === "test"
		? "test"
		: "live";
};

const configuredEnvironment = (env: EnvSnapshot): Environment | undefined => {
	const value = envText(env, "DARAJA_ENVIRONMENT");
	return ENVIRONMENTS.find((environment) => environment === value);
};

export const resolveInstanceMode = (env: EnvSnapshot): InstanceMode => {
	const environment = configuredEnvironment(env);
	if (environment === undefined) return resolveNodeEnvMode(env);
	return environment === "production" ? "live" : "test";
};

const HTTPS_URL = /^https:\/\//i;

const callbackBaseIssue = (
	env: EnvSnapshot,
	context: ValidationContext,
): VariableIssue | null => {
	if (resolveNodeEnvMode(env) !== "live") return null;
	const baseURL = context.baseURL?.trim();
	if (baseURL) {
		return HTTPS_URL.test(baseURL)
			? null
			: invalidVariable("baseURL", "CALLBACK_URL_NOT_HTTPS");
	}
	const senlyURL = envText(env, "SENLY_URL");
	if (senlyURL === undefined) {
		return { type: "missing_variable", variable: "SENLY_URL" };
	}
	return HTTPS_URL.test(senlyURL)
		? null
		: invalidVariable("SENLY_URL", "CALLBACK_URL_NOT_HTTPS");
};

const listedCallbackSourceIps = (env: EnvSnapshot) =>
	parseCallbackSourceIps(envText(env, "DARAJA_CALLBACK_SOURCE_IPS"));

const LOCAL_SANDBOX_SOURCE_IPS = ["127.0.0.1", "::1"] as const;

export const getApiUrlOverride = (env: EnvSnapshot) =>
	localSandboxUrl(envText(env, "DARAJA_API_URL"));

export const usesLocalSandbox = (env: EnvSnapshot): boolean =>
	getApiUrlOverride(env) !== undefined &&
	resolveNodeEnvMode(env) === "test" &&
	resolveInstanceMode(env) === "test";

export const getCallbackSourceIps = (env: EnvSnapshot): readonly string[] => {
	const listed = listedCallbackSourceIps(env);
	const addresses = isValidCallbackSourceIpList(listed) ? listed : [];
	return usesLocalSandbox(env)
		? [...addresses, ...LOCAL_SANDBOX_SOURCE_IPS]
		: addresses;
};

const apiUrlIssues = (env: EnvSnapshot): VariableIssue[] => {
	if (envText(env, "DARAJA_API_URL") === undefined) return [];
	const apiUrl = getApiUrlOverride(env);
	if (apiUrl === undefined) {
		return [invalidVariable("DARAJA_API_URL", "DARAJA_API_URL_INVALID")];
	}
	return !usesLocalSandbox(env)
		? [invalidVariable("DARAJA_API_URL", "DARAJA_API_URL_LOCAL_IN_PRODUCTION")]
		: [];
};

const stkSettingIssues = (env: EnvSnapshot): VariableIssue[] => {
	const issues: VariableIssue[] = [];
	const transactionType = envText(env, "DARAJA_TRANSACTION_TYPE");
	if (
		transactionType !== undefined &&
		!TRANSACTION_TYPES.some((type) => type === transactionType)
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
		!TILL_NUMBER.test(envText(env, "DARAJA_TILL_NUMBER") ?? "")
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

const validateConfiguration = (
	env: EnvSnapshot,
	context: ValidationContext,
): VariableIssue[] => {
	const issues: VariableIssue[] = [
		...stkSettingIssues(env),
		...apiUrlIssues(env),
	];
	const environment = configuredEnvironment(env);
	if (envText(env, "DARAJA_ENVIRONMENT") !== undefined && !environment) {
		issues.push(
			invalidVariable("DARAJA_ENVIRONMENT", "DARAJA_ENVIRONMENT_UNKNOWN"),
		);
	}
	if (environment === "production" && resolveNodeEnvMode(env) === "test") {
		issues.push(
			invalidVariable(
				"DARAJA_ENVIRONMENT",
				"DARAJA_PRODUCTION_HOST_OUTSIDE_PRODUCTION",
			),
		);
	}
	if (resolveInstanceMode(env) === "live") {
		if (envText(env, "DARAJA_BUSINESS_SHORT_CODE") === SANDBOX_SHORT_CODE) {
			issues.push(
				invalidVariable(
					"DARAJA_BUSINESS_SHORT_CODE",
					"DARAJA_SANDBOX_SHORT_CODE_IN_PRODUCTION",
				),
			);
		}
		if (envText(env, "DARAJA_PASS_KEY") === SANDBOX_PASS_KEY) {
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

export const COLLECT_GROUP: VariableGroup = {
	name: "collect",
	port: "collect",
	warnWhenUnset: false,
	requirements: [
		requireAll(
			"DARAJA_CONSUMER_KEY",
			"DARAJA_CONSUMER_SECRET",
			"DARAJA_BUSINESS_SHORT_CODE",
			"DARAJA_PASS_KEY",
		),
	],
};

export const REFUND_GROUP: VariableGroup = {
	name: "refund",
	port: "refund",
	warnWhenUnset: true,
	requirements: [
		requireAll("DARAJA_INITIATOR_NAME"),
		requireOneOf("DARAJA_SECURITY_CREDENTIAL", "DARAJA_INITIATOR_PASSWORD"),
	],
};

export const PAYOUT_GROUP: VariableGroup = {
	name: "payout",
	port: "payout",
	warnWhenUnset: false,
	requirements: [
		{
			type: "fallback",
			prefer: [
				requireAll("DARAJA_B2C_CONSUMER_KEY", "DARAJA_B2C_CONSUMER_SECRET"),
			],
			otherwise: [requireAll("DARAJA_CONSUMER_KEY", "DARAJA_CONSUMER_SECRET")],
		},
		{
			type: "fallback",
			prefer: [requireAll("DARAJA_B2C_SHORT_CODE")],
			otherwise: [requireAll("DARAJA_BUSINESS_SHORT_CODE")],
		},
		{
			type: "fallback",
			prefer: [
				requireAll("DARAJA_B2C_INITIATOR_NAME"),
				requireOneOf(
					"DARAJA_B2C_SECURITY_CREDENTIAL",
					"DARAJA_B2C_INITIATOR_PASSWORD",
				),
			],
			otherwise: [
				requireAll("DARAJA_INITIATOR_NAME"),
				requireOneOf("DARAJA_SECURITY_CREDENTIAL", "DARAJA_INITIATOR_PASSWORD"),
			],
		},
	],
};

export const CATALOG_NETWORK: CatalogNetwork = {
	id: "mpesa",
	slug: "mpesa",
	name: "M-PESA",
	flow: "PUSH_PROMPT",
	assets: [{ symbol: "KES", unit: "KES" }],
	assetSelection: false,
	receivingAccountVariable: "DARAJA_BUSINESS_SHORT_CODE",
	mode: resolveInstanceMode,
	required: COLLECT_GROUP,
	optional: [REFUND_GROUP, PAYOUT_GROUP],
	validate: validateConfiguration,
};
export const LEGACY_SECRETS = ["DARAJA_PULL_NOMINATED_NUMBER"] as const;

const variableDetails = new Map(
	Object.entries({
		apiUrl: {
			summary: "Loopback URL of the local Daraja sandbox in test mode.",
			valueType: "url",
			publicPreview: true,
			condition: {
				accepts: (env) =>
					usesLocalSandbox({
						DARAJA_API_URL: env.DARAJA_API_URL ?? "",
						NODE_ENV: env.NODE_ENV ?? "",
						DARAJA_ENVIRONMENT: env.DARAJA_ENVIRONMENT ?? "",
					}),
				errorMessage:
					"Use a loopback sandbox URL in test mode outside production.",
			},
		},
		consumerKey: { summary: "Daraja application consumer key." },
		consumerSecret: { summary: "Daraja application consumer secret." },
		businessShortCode: {
			condition: fieldCondition(
				configFields.businessShortCode.name,
				(value) => SHORT_CODE.test(value),
				"Enter a 5 to 9 digit business short code.",
			),
			summary: "Daraja business paybill or store shortcode.",
			publicPreview: true,
		},
		passKey: { summary: "Daraja STK Push online passkey." },
		callbackTokenSecret: {
			summary: "Signing secret for Daraja callback route tokens.",
		},
		callbackSourceIps: {
			condition: fieldCondition(
				configFields.callbackSourceIps.name,
				(value) => isValidCallbackSourceIpList(parseCallbackSourceIps(value)),
				"Enter up to 50 comma-separated IPv4 addresses.",
			),
			summary: "Comma-separated source IP allowlist for Daraja callbacks.",
			publicPreview: true,
		},
		transactionType: {
			summary: "Daraja STK Push transaction type.",
			valueType: "enum",
			allowedValues: TRANSACTION_TYPES,
			publicPreview: true,
		},
		tillNumber: {
			condition: fieldCondition(
				configFields.tillNumber.name,
				(value) => TILL_NUMBER.test(value),
				"Enter a 5 to 10 digit till number.",
			),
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
			condition: fieldCondition(
				configFields.b2cShortCode.name,
				(value) => SHORT_CODE.test(value),
				"Enter a 5 to 9 digit B2C short code.",
			),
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
				errorMessage: "Set DARAJA_C2B_ENABLED=true to verify Paybill receipts.",
			},
		},
	} satisfies Record<
		keyof typeof templateFields,
		Omit<CatalogVariable, "name" | "secret">
	>),
);

const sandboxValues = new Map([
	[configFields.businessShortCode.name, SANDBOX_SHORT_CODE],
	[configFields.passKey.name, SANDBOX_PASS_KEY],
]);

export const catalogEntry: CatalogEntry & {
	key: typeof PROVIDER_ID;
} = {
	key: PROVIDER_ID,
	name: "M-PESA",
	adapterId: PROVIDER_ID,
	browserTransports: [],
	variables: [
		...Object.entries(templateFields).map(([key, field]) => ({
			...field,
			...variableDetails.get(key),
		})),
		{
			...configFields.environment,
			summary: "Daraja environment for M-PESA requests.",
			valueType: "enum",
			allowedValues: ENVIRONMENTS,
			exampleValue: "sandbox",
			publicPreview: true,
		},
		{ name: "SENLY_URL", secret: false, publicPreview: true },
	],
	template: Object.values(templateFields).map(({ name }) => ({
		key: name,
		value: sandboxValues.get(name) ?? "",
	})),
	peers: [],
	networks: [CATALOG_NETWORK],
};
