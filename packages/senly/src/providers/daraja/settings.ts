import { SenlyError } from "@senly/errors";

import { groupMissing, prefersFallback } from "@/core/providers/activation";
import {
	DARAJA_CATALOG_NETWORK,
	DARAJA_COLLECT_GROUP,
	DARAJA_PAYOUT_GROUP,
	DARAJA_REFUND_GROUP,
	darajaApiUrlOverride,
	darajaCallbackSourceIps,
	darajaMode,
	envText,
} from "@/core/providers/catalog";
import {
	providerEnvironment,
	readProviderEnvironment,
} from "@/core/providers/load";
import type { EnvSnapshot, VariableIssue } from "@/core/providers/types";

import type { DarajaApp } from "./apps";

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

export type DarajaSettingsResult =
	| { ok: true; settings: DarajaSettings }
	| { ok: false; issues: readonly VariableIssue[] };

const DEFAULT_PULL_LOOKBACK_HOURS = 2;

const required = (env: EnvSnapshot, name: string): string => {
	const value = envText(env, name);
	if (value === undefined) {
		throw new SenlyError(
			`${name} is required by a group the catalogue marked complete.`,
		);
	}
	return value;
};

const initiatorFrom = (
	env: EnvSnapshot,
	prefix: "DARAJA_" | "DARAJA_B2C_",
): DarajaInitiator => ({
	name: required(env, `${prefix}INITIATOR_NAME`),
	securityCredential: envText(env, `${prefix}SECURITY_CREDENTIAL`),
	password: envText(env, `${prefix}INITIATOR_PASSWORD`),
});

const stkTargetFrom = (env: EnvSnapshot): DarajaStkTarget => {
	const tillNumber = envText(env, "DARAJA_TILL_NUMBER");
	return envText(env, "DARAJA_TRANSACTION_TYPE") === "till" &&
		tillNumber !== undefined
		? { transactionType: "till", tillNumber }
		: { transactionType: "paybill" };
};

const pullFrom = (
	env: EnvSnapshot,
): { nominatedNumber: string; lookbackHours: number } | undefined => {
	const nominatedNumber = envText(env, "DARAJA_PULL_NOMINATED_NUMBER");
	if (nominatedNumber === undefined) return undefined;
	const hours = Number(envText(env, "DARAJA_PULL_LOOKBACK_HOURS"));
	return {
		nominatedNumber,
		lookbackHours:
			Number.isFinite(hours) && hours >= 1
				? hours
				: DEFAULT_PULL_LOOKBACK_HOURS,
	};
};

const payoutFrom = (env: EnvSnapshot): DarajaPayoutSettings => {
	const ownApp = prefersFallback(
		env,
		DARAJA_PAYOUT_GROUP,
		"DARAJA_B2C_CONSUMER_KEY",
	);
	const ownShortCode = prefersFallback(
		env,
		DARAJA_PAYOUT_GROUP,
		"DARAJA_B2C_SHORT_CODE",
	);
	const ownInitiator = prefersFallback(
		env,
		DARAJA_PAYOUT_GROUP,
		"DARAJA_B2C_INITIATOR_NAME",
	);
	return {
		tokenApp: ownApp ? "b2c" : "primary",
		consumerKey: required(
			env,
			ownApp ? "DARAJA_B2C_CONSUMER_KEY" : "DARAJA_CONSUMER_KEY",
		),
		consumerSecret: required(
			env,
			ownApp ? "DARAJA_B2C_CONSUMER_SECRET" : "DARAJA_CONSUMER_SECRET",
		),
		shortCode: required(
			env,
			ownShortCode ? "DARAJA_B2C_SHORT_CODE" : "DARAJA_BUSINESS_SHORT_CODE",
		),
		initiator: initiatorFrom(env, ownInitiator ? "DARAJA_B2C_" : "DARAJA_"),
	};
};

export const darajaEnvironment = (env: EnvSnapshot): DarajaEnvironment =>
	darajaMode(env) === "live" ? "production" : "sandbox";

export const darajaApiUrl = (
	settings: Pick<DarajaSettings, "environment" | "apiUrl">,
): string => settings.apiUrl ?? DARAJA_HOSTS[settings.environment];

export const parseDarajaSettings = (
	env: EnvSnapshot,
	context: { baseURL: string | null } = { baseURL: null },
): DarajaSettingsResult => {
	const issues = [
		...groupMissing(env, DARAJA_COLLECT_GROUP),
		...DARAJA_CATALOG_NETWORK.validate(env, context),
	];
	if (issues.length > 0) return { ok: false, issues };
	const primaryInitiator =
		groupMissing(env, DARAJA_REFUND_GROUP).length === 0
			? initiatorFrom(env, "DARAJA_")
			: undefined;
	const settings: DarajaSettings = {
		environment: darajaEnvironment(env),
		apiUrl: darajaApiUrlOverride(env),
		stkTarget: stkTargetFrom(env),
		callbackSourceIps: darajaCallbackSourceIps(env),
		callbackTokenSecret: envText(env, "DARAJA_CALLBACK_TOKEN_SECRET"),
		collect: {
			consumerKey: required(env, "DARAJA_CONSUMER_KEY"),
			consumerSecret: required(env, "DARAJA_CONSUMER_SECRET"),
			businessShortCode: required(env, "DARAJA_BUSINESS_SHORT_CODE"),
			passKey: required(env, "DARAJA_PASS_KEY"),
		},
	};
	if (primaryInitiator !== undefined) {
		settings.refund = { initiator: primaryInitiator };
		settings.balance = { initiator: primaryInitiator };
	}
	if (groupMissing(env, DARAJA_PAYOUT_GROUP).length === 0) {
		settings.payout = payoutFrom(env);
	}
	const pull = pullFrom(env);
	if (pull !== undefined) settings.pull = pull;
	return { ok: true, settings };
};

export const SIMULATOR_DARAJA_SETTINGS: DarajaSettings = {
	environment: "sandbox",
	stkTarget: { transactionType: "paybill" },
	callbackSourceIps: [],
	callbackTokenSecret: undefined,
	collect: {
		consumerKey: "senly-test-clock",
		consumerSecret: "senly-test-clock",
		businessShortCode: "174379",
		passKey: "senly-test-clock",
	},
	refund: {
		initiator: {
			name: "senly-test-clock",
			securityCredential: "simulated",
			password: undefined,
		},
	},
	payout: {
		tokenApp: "primary",
		consumerKey: "senly-test-clock",
		consumerSecret: "senly-test-clock",
		shortCode: "174379",
		initiator: {
			name: "senly-test-clock",
			securityCredential: "simulated",
			password: undefined,
		},
	},
	balance: {
		initiator: {
			name: "senly-test-clock",
			securityCredential: "simulated",
			password: undefined,
		},
	},
};

interface InstalledSettings {
	settings: DarajaSettings | null;
	environment: DarajaEnvironment;
	apiUrl: string;
}

let installed: InstalledSettings | undefined;

const snapshotSettings = (
	env: EnvSnapshot,
	result: DarajaSettingsResult = parseDarajaSettings(env),
): InstalledSettings => ({
	settings: result.ok ? result.settings : null,
	environment: darajaEnvironment(env),
	apiUrl: darajaApiUrl({
		environment: darajaEnvironment(env),
		apiUrl: darajaApiUrlOverride(env),
	}),
});

// Trade-off: with no running instance (a CLI call or a direct unit call) each read takes a fresh snapshot instead of failing.
const current = (): InstalledSettings =>
	installed ?? snapshotSettings(readProviderEnvironment());

export const darajaSettings = (): DarajaSettings | null => current().settings;

export const requireDarajaSettings = (): DarajaSettings => {
	const settings = current().settings;
	if (settings === null) {
		throw new SenlyError(
			"Daraja has no complete DARAJA_* configuration on this instance.",
		);
	}
	return settings;
};

export const resolveDarajaEnvironment = (): DarajaEnvironment =>
	current().environment;

export const resolveDarajaApiUrl = (): string => current().apiUrl;

export const installDarajaSettings = (
	env: EnvSnapshot,
	result: DarajaSettingsResult,
): (() => void) => {
	const snapshot = Object.freeze(snapshotSettings(env, result));
	installed = snapshot;
	return () => {
		if (installed === snapshot) installed = undefined;
	};
};

export type DarajaOptions = DarajaStkTarget & {
	callbackSourceIps: readonly string[];
};

export const darajaOptions = (): DarajaOptions => {
	const settings = darajaSettings();
	return {
		...(settings?.stkTarget ?? { transactionType: "paybill" }),
		callbackSourceIps:
			settings?.callbackSourceIps ??
			darajaCallbackSourceIps(providerEnvironment()),
	};
};
