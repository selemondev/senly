import type { AgentGuidance } from "@senly/core/errors";
import { tunnelEventsToken } from "@senly/core/security";
import type { TunnelStatus } from "@senly/machines/tunnel/tunnel.machine";

import { type CancelReport, reportCancel, withRunSignal } from "./abort";
import type { LoadedConfig } from "./config";
import { CliError } from "./errors";
import type { Output } from "./output";
import { plain } from "./redact";
import { cli, quote } from "./runner";

export const TUNNEL_KEYS = [
	"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
	"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
	"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
];

export type ConnectedTunnel = Extract<TunnelStatus, { state: "connected" }>;

export interface DevApp {
	apiURL: string;
	origin: string;
	secret: string | undefined;
	rerun: string;
}

export const URL_ENV = [
	"SENLY_URL",
	"NEXT_PUBLIC_SENLY_URL",
	"PUBLIC_SENLY_URL",
	"NUXT_PUBLIC_SENLY_URL",
];

export const resolveDevApp = (
	loaded: LoadedConfig,
	opts: { url: string | undefined; rerun: string },
): DevApp => {
	const raw =
		opts.url ??
		loaded.baseURL ??
		URL_ENV.map((key) => process.env[key]).find(Boolean);
	if (raw === undefined) {
		throw new CliError({
			reason: "missing_url",
			message: "Can't tell where the app is running.",
			rows: [["Looked in", "--url, baseURL in the billing file, SENLY_URL"]],
			fix: {
				text: "Pass the app's address:",
				command: `${opts.rerun} --url http://localhost:3000`,
			},
		});
	}
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new CliError({
			reason: "invalid_url",
			message: `Can't use ${raw} as the app URL.`,
			rows: [
				["Expected", "a protocol and host, such as http://localhost:3000"],
			],
			fix: {
				text: "Pass the app's address:",
				command: `${opts.rerun} --url http://localhost:3000`,
			},
			data: { url: raw },
		});
	}
	const apiURL =
		url.pathname === "/"
			? `${url.origin}${loaded.basePath.replace(/\/+$/, "")}`
			: `${url.origin}${url.pathname.replace(/\/+$/, "")}`;

	const secret = process.env.SENLY_SECRET || undefined;

	const rerun =
		opts.url === undefined
			? opts.rerun
			: `${opts.rerun} --url ${quote(opts.url)}`;
	return { apiURL, origin: url.origin, secret, rerun };
};

const isObject = (value: unknown): value is object =>
	value instanceof Object && !Array.isArray(value);

const isString = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const isBoolean = (value: unknown): value is boolean =>
	Object.prototype.toString.call(value) === "[object Boolean]";

const isNumber = (value: unknown): value is number =>
	Object.prototype.toString.call(value) === "[object Number]";

// STRUCTURAL: extracts a human-readable connection failure message from any thrown error or AggregateError.
export const connectionFailure = (error: unknown): string => {
	if (error instanceof AggregateError) {
		const reasons = [...new Set(error.errors.map(connectionFailure))].filter(
			Boolean,
		);
		if (reasons.length > 0) return reasons.join("; ");
	}
	if (!(error instanceof Error)) return String(error);
	if (error.message !== "") return error.message;
	return "code" in error && isString(error.code) ? error.code : "";
};

export const callApp = async (
	app: DevApp,
	path: string,
	init: {
		method?: "GET" | "POST" | "PUT" | "DELETE";
		body?: object;
		headers?: Record<string, string>;
		signal?: AbortSignal;
		inFlight?: CancelReport;
	} = {},
): Promise<Response> => {
	const signal = withRunSignal(init.signal);
	const method = init.method ?? "GET";
	const inFlight = init.inFlight ?? {
		state: `The ${method} ${path} request was sent, so the app may have applied it.`,
	};
	if (method !== "GET") reportCancel(inFlight);
	const headers = new Headers(init.headers);
	if (app.secret)
		headers.set("authorization", `Bearer ${tunnelEventsToken(app.secret)}`);
	if (init.body !== undefined) headers.set("content-type", "application/json");
	try {
		const response = await fetch(`${app.apiURL}${path}`, {
			method,
			headers,
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
			signal,
		});
		if (method !== "GET") {
			reportCancel(
				response.ok
					? {
							...inFlight,
							state: `The app applied the ${method} ${path} request.`,
						}
					: undefined,
			);
		}
		return response;
	} catch (error) {
		if (signal.aborted) throw error;
		const cause =
			error instanceof Error && error.cause !== undefined ? error.cause : error;
		throw new CliError({
			reason: "app_unreachable",
			message: `Couldn't reach the app at ${app.origin}.`,
			rows: [
				[
					"Cause",
					plain(connectionFailure(cause)) ||
						"The connection failed without an error message.",
				],
			],
			fix: { text: "Start the dev server, then run:", command: app.rerun },
			data: { url: app.origin },
		});
	}
};

// STRUCTURAL: parses an arbitrary HTTP JSON response whose schema is validated by each caller.
export const readJson = async (response: Response): Promise<unknown> => {
	try {
		return await response.json();
	} catch {
		return undefined;
	}
};

// STRUCTURAL: extracts an error message from an untyped HTTP JSON error payload.
export const apiErrorMessage = (response: Response, body: unknown): string => {
	if (
		isObject(body) &&
		"error" in body &&
		isObject(body.error) &&
		"message" in body.error &&
		isString(body.error.message)
	)
		return body.error.message;
	return `The app answered HTTP ${response.status}.`;
};

const RETRIES: Record<AgentGuidance["retry"], true> = {
	same_request: true,
	new_attempt: true,
	new_request: true,
	after_wait: true,
	none: true,
};

// STRUCTURAL: extracts validated AgentGuidance from an untyped HTTP JSON error payload.
export const apiErrorAgent = (body: unknown): AgentGuidance | undefined => {
	if (
		!isObject(body) ||
		!("error" in body) ||
		!isObject(body.error) ||
		!("agent" in body.error)
	)
		return undefined;
	const { agent } = body.error;
	if (
		!isObject(agent) ||
		!("retry" in agent) ||
		!isString(agent.retry) ||
		!Object.hasOwn(RETRIES, agent.retry) ||
		!("needs_customer" in agent) ||
		!isBoolean(agent.needs_customer) ||
		!("instruction" in agent) ||
		!isString(agent.instruction) ||
		("wait_seconds" in agent && !isNumber(agent.wait_seconds))
	)
		return undefined;
	// SAFETY: every AgentGuidance field was checked above.
	return agent as AgentGuidance;
};

export const isTunnelStatus = (value: unknown): value is TunnelStatus => {
	if (!isObject(value) || !("state" in value)) return false;
	switch (value.state) {
		case "disabled":
		case "connecting":
			return true;
		case "connected":
			return "url" in value && isString(value.url);
		case "error":
			return "message" in value && isString(value.message);
		default:
			return false;
	}
};

export const requireConnectedTunnel = async (
	app: DevApp,
): Promise<ConnectedTunnel> => {
	const response = await callApp(app, "/tunnel/status");
	const body = await readJson(response);
	if (response.status === 404) {
		throw new CliError({
			reason: "tunnel_disabled",
			message: "Can't use the tunnel. The app has no tunnel route.",
			rows: [["Looked at", `${app.apiURL}/tunnel/status`]],
			fix: {
				text: "Turn the tunnel on with:",
				command: cli("init", "--tunnel"),
			},
		});
	}
	if (!response.ok || !isTunnelStatus(body)) {
		throw new CliError({
			reason: "tunnel_status_unknown",
			message: "Failed to read the tunnel status.",
			rows: [
				[
					"App said",
					plain(
						response.ok
							? `${app.apiURL}/tunnel/status didn't return a tunnel status.`
							: apiErrorMessage(response, body),
					),
				],
			],
			fix: { text: "Check the setup with:", command: cli("doctor") },
			agent: response.ok ? undefined : apiErrorAgent(body),
		});
	}
	switch (body.state) {
		case "connected":
			return body;
		case "disabled":
			throw new CliError({
				reason: "tunnel_disabled",
				message: "Can't use the tunnel. The app reports it as off.",
				rows: [["Needs", `${TUNNEL_KEYS.join(", ")} in .env`]],
				fix: {
					text: "Restart the dev server after setting them, then run:",
					command: app.rerun,
				},
			});
		case "connecting":
			throw new CliError({
				reason: "tunnel_connecting",
				message: "Can't use the tunnel yet. It is still connecting.",
				fix: { text: "Wait a few seconds, then run:", command: app.rerun },
			});
		case "error":
			throw new CliError({
				reason: "tunnel_error",
				message: "Failed to connect the tunnel.",
				rows: [["App said", plain(body.message)]],
				fix: { text: "Check the setup with:", command: cli("doctor") },
			});
	}
};

const fractionDigits = (currency: string): number => {
	try {
		return (
			new Intl.NumberFormat("en-US", {
				style: "currency",
				currency,
			}).resolvedOptions().maximumFractionDigits ?? 2
		);
	} catch {
		return 2;
	}
};

export const shorten = (id: string, prefix: string): string =>
	id.startsWith(prefix) && id.length > prefix.length + 4
		? `${prefix}…${id.slice(-4)}`
		: id;

export const formatAmount = (amount: number, currency?: string): string => {
	if (currency === undefined) return String(amount);
	const digits = fractionDigits(currency);
	const major = (amount / 10 ** digits).toLocaleString("en-US", {
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
	});
	return `${currency} ${major}`;
};

export const withSpinner = async <T>(
	output: Output,
	label: string,
	task: () => Promise<T>,
	done: (value: T) => string,
): Promise<T> => {
	const spin = output.spinner();
	spin.start(label);
	let value: T;
	try {
		value = await task();
	} catch (error) {
		spin.clear();
		throw error;
	}
	spin.stop(done(value));
	return value;
};
