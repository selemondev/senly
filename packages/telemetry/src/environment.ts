import { ENV, getEnvVar } from "@senly/std-env";

import type { TelemetryEnvironment } from "./schema.js";

type Runtime = TelemetryEnvironment["runtime"];

/** Environment variables that CI providers set; any of them set to a value other than `0`/`false` means CI. */
export const CI_ENV_VARS = [
	"CI",
	"CONTINUOUS_INTEGRATION",
	"BUILD_NUMBER",
	"RUN_ID",
	"GITHUB_ACTIONS",
	"GITLAB_CI",
	"CIRCLECI",
	"TRAVIS",
	"BUILDKITE",
	"JENKINS_URL",
	"TF_BUILD",
	"CODEBUILD_BUILD_ID",
	"TEAMCITY_VERSION",
	"BITBUCKET_BUILD_NUMBER",
] as const;

const IDENTIFIER = /^[a-z0-9_]{1,20}$/;
const VERSION = /^[0-9A-Za-z.+-]{1,40}$/;

type RuntimeGlobals = {
	Bun?: { version?: string };
	Deno?: { version?: { deno?: string } };
	navigator?: { userAgent?: string };
	process?: { versions?: { node?: string }; platform?: string; arch?: string };
};

// SAFETY: every field is optional and read with optional chaining, so a runtime lacking any of them is safe.
const runtimeGlobals = () => globalThis as RuntimeGlobals;

export function detectRuntime(): Runtime {
	const g = runtimeGlobals();
	// Workers with nodejs_compat also expose `process`, so the user agent is checked first.
	if (g.navigator?.userAgent === "Cloudflare-Workers") return "workerd";
	if (g.Bun) return "bun";
	if (g.Deno) return "deno";
	if (g.process?.versions?.node) return "node";
	return "other";
}

function runtimeVersion(runtime: Runtime): string {
	const g = runtimeGlobals();
	const version =
		runtime === "bun"
			? g.Bun?.version
			: runtime === "deno"
				? g.Deno?.version?.deno
				: runtime === "node"
					? g.process?.versions?.node
					: undefined;
	return version && VERSION.test(version) ? version : "unknown";
}

function isCi(): boolean {
	return CI_ENV_VARS.some((key) => {
		const value = getEnvVar(key);
		return (
			value !== undefined &&
			value !== "" &&
			value !== "0" &&
			value.toLowerCase() !== "false"
		);
	});
}

function nodeEnv(): TelemetryEnvironment["nodeEnv"] {
	const value = ENV.NODE_ENV;
	if (value === "development" || value === "dev") return "development";
	if (value === "production" || value === "test") return value;
	return "other";
}

export function getTelemetryEnvironment(): TelemetryEnvironment {
	const runtime = detectRuntime();
	const proc = runtime === "workerd" ? undefined : runtimeGlobals().process;
	const platform = proc?.platform;
	return {
		os:
			platform === "linux" || platform === "darwin" || platform === "win32"
				? platform
				: "other",
		arch: proc?.arch && IDENTIFIER.test(proc.arch) ? proc.arch : "unknown",
		runtime,
		runtimeVersion: runtimeVersion(runtime),
		ci: isCi(),
		nodeEnv: nodeEnv(),
	};
}
