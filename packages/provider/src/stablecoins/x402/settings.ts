import { trimTrailing } from "@senly/shared";

import type {
	EnvSnapshot,
	InstanceMode,
	VariableIssue,
	X402Report,
} from "../../configuration/catalog";
import { invalidVariable } from "../../configuration/issues";

export const X402_FACILITATOR_URL_VARIABLE = "SENLY_X402_FACILITATOR_URL";
export const X402_FACILITATOR_TOKEN_VARIABLE = "SENLY_X402_FACILITATOR_TOKEN";

export type X402FacilitatorSettings =
	| { readonly state: "unset" }
	| { readonly state: "invalid"; readonly issue: VariableIssue }
	| {
			readonly state: "configured";
			readonly url: string;
			readonly origin: string;
			readonly token: string | null;
	  };

export type ConfiguredX402Facilitator = Extract<
	X402FacilitatorSettings,
	{ state: "configured" }
>;

const RELAXED_NODE_ENVS = {
	development: true,
	dev: true,
	test: true,
} as const satisfies Readonly<Record<string, true>>;

export const readX402FacilitatorSettings = (
	env: EnvSnapshot,
	instance: { mode: InstanceMode | "none"; storedMode: InstanceMode | null },
): X402FacilitatorSettings => {
	const configuredUrl = env[X402_FACILITATOR_URL_VARIABLE]?.trim() ?? "";
	if (configuredUrl === "") return { state: "unset" };
	const invalid = (
		code: "X402_FACILITATOR_URL_INVALID" | "X402_FACILITATOR_URL_NOT_HTTPS",
	): X402FacilitatorSettings => ({
		state: "invalid",
		issue: invalidVariable(X402_FACILITATOR_URL_VARIABLE, code),
	});
	if (!URL.canParse(configuredUrl))
		return invalid("X402_FACILITATOR_URL_INVALID");
	const url = new URL(configuredUrl);
	if (
		(url.protocol !== "https:" && url.protocol !== "http:") ||
		url.username !== "" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== ""
	) {
		return invalid("X402_FACILITATOR_URL_INVALID");
	}
	const requiresHttps =
		!Object.hasOwn(RELAXED_NODE_ENVS, env.NODE_ENV ?? "") ||
		instance.mode === "live" ||
		instance.storedMode === "live";
	if (requiresHttps && url.protocol !== "https:") {
		return invalid("X402_FACILITATOR_URL_NOT_HTTPS");
	}
	const token = env[X402_FACILITATOR_TOKEN_VARIABLE]?.trim() ?? "";
	if (token !== "" && !/^[\x21-\x7e]+$/.test(token)) {
		return {
			state: "invalid",
			issue: invalidVariable(
				X402_FACILITATOR_TOKEN_VARIABLE,
				"X402_FACILITATOR_TOKEN_INVALID",
			),
		};
	}
	return {
		state: "configured",
		url: url.origin + trimTrailing(url.pathname, "/"),
		origin: url.origin,
		token: token === "" ? null : token,
	};
};

export const x402Report = (settings: X402FacilitatorSettings): X402Report =>
	settings.state === "configured"
		? { state: "configured", origin: settings.origin, reasons: [] }
		: settings.state === "invalid"
			? { state: "invalid", origin: null, reasons: [settings.issue] }
			: { state: "unset", origin: null, reasons: [] };
