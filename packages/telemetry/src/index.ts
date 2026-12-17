export * from "./schema.js";
export {
	DEFAULT_TELEMETRY_ENDPOINT,
	type TelemetryConfig,
	type TelemetryDecision,
	type TelemetryOptions,
	resolveTelemetryConfig,
} from "./config.js";
export {
	type TelemetrySettings,
	getTelemetrySettingsPath,
	readTelemetrySettings,
	updateTelemetrySettings,
} from "./store.js";
export {
	getSessionId,
	readAnonymousId,
	resolveAnonymousId,
	resolveProjectId,
} from "./ids.js";
export {
	CI_ENV_VARS,
	detectRuntime,
	getTelemetryEnvironment,
} from "./environment.js";
export {
	TELEMETRY_NOTICE,
	TELEMETRY_TIMEOUT_MS,
	type TelemetryClient,
	type TelemetryClientOptions,
	createTelemetry,
	markNoticeShown,
	setTelemetryEnabled,
	shouldShowNotice,
} from "./client.js";
