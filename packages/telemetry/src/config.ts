import { ENV, getEnvVar } from "@senly/std-env";

import { readTelemetrySettings } from "./store.js";

export const DEFAULT_TELEMETRY_ENDPOINT = "https://telemetry.senly.app";

/** What decided whether telemetry is on, in the order the rules are checked. */
export type TelemetryDecision =
	| "do-not-track"
	| "env-disabled"
	| "option-disabled"
	| "user-disabled"
	| "env-enabled"
	| "test-environment"
	| "default";

export type TelemetryOptions = {
	enabled?: boolean;
	debug?: boolean;
};

export type TelemetryConfig = {
	enabled: boolean;
	debug: boolean;
	endpoint: string;
	reason: TelemetryDecision;
};

const isOn = (value: string | undefined) =>
	value === "1" || value?.toLowerCase() === "true";

const TELEMETRY_OFF = new Set(["0", "false", "off", "no", "disabled"]);
const TELEMETRY_ON = new Set(["1", "true", "on", "yes"]);

async function decide(
	options: TelemetryOptions,
): Promise<Pick<TelemetryConfig, "enabled" | "reason">> {
	if (isOn(ENV.DO_NOT_TRACK)) return { enabled: false, reason: "do-not-track" };
	const envSetting = ENV.SENLY_TELEMETRY?.trim().toLowerCase() ?? "";
	if (TELEMETRY_OFF.has(envSetting)) {
		return { enabled: false, reason: "env-disabled" };
	}
	if (options.enabled === false)
		return { enabled: false, reason: "option-disabled" };
	const envEnabled = TELEMETRY_ON.has(envSetting);
	if (!envEnabled && (await readTelemetrySettings()).enabled === false) {
		return { enabled: false, reason: "user-disabled" };
	}
	if (
		ENV.NODE_ENV === "test" ||
		getEnvVar("VITEST") ||
		getEnvVar("JEST_WORKER_ID")
	) {
		return { enabled: false, reason: "test-environment" };
	}
	return { enabled: true, reason: envEnabled ? "env-enabled" : "default" };
}

export async function resolveTelemetryConfig(
	options: TelemetryOptions = {},
): Promise<TelemetryConfig> {
	return {
		...(await decide(options)),
		debug: options.debug === true || isOn(ENV.SENLY_TELEMETRY_DEBUG),
		endpoint: (
			ENV.SENLY_TELEMETRY_ENDPOINT || DEFAULT_TELEMETRY_ENDPOINT
		).replace(/\/+$/, ""),
	};
}
