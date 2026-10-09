import type { LoadedConfig } from "./config";
import { CliError, EXIT } from "./errors";
import type { Output } from "./output";
import { cli, quote } from "./runner";

/** The .env keys the tunnel plugin needs before it connects. */
export const TUNNEL_KEYS = [
	"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
	"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
	"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
];

/** The tunnel plugin's `GET <basePath>/tunnel/status` body. */
export type TunnelStatus =
	| { state: "disabled" }
	| { state: "connecting" }
	| { state: "connected"; url: string; tunnelId: string; hostname: string }
	| { state: "error"; message: string };

export type ConnectedTunnel = Extract<TunnelStatus, { state: "connected" }>;

/** The user's running app, as `listen` and `trigger` reach it over HTTP. */
export interface DevApp {
	/** Where the Senly routes are mounted: origin plus base path, no trailing slash. */
	apiURL: string;
	origin: string;
	secret: string | undefined;
	/** The command as the user should rerun it, including `--url` when they passed one, for `fix:` lines. */
	rerun: string;
}

// The same variables Senly reads when createSenly has no baseURL.
export const URL_ENV = [
	"SENLY_URL",
	"NEXT_PUBLIC_SENLY_URL",
	"PUBLIC_SENLY_URL",
	"NUXT_PUBLIC_SENLY_URL",
];

/**
 * Resolves the app's URL (`--url`, then the config's baseURL, then SENLY_URL) and its instance secret. `rerun` is the
 * command without `--url`.
 */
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
			code: "APP_URL_MISSING",
			message: "Couldn't tell where your app is running",
			why: "Your billing config has no baseURL and SENLY_URL isn't set.",
			fix: `${opts.rerun} --url http://localhost:3000`,
			exit: EXIT.usage,
		});
	}
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new CliError({
			code: "APP_URL_INVALID",
			message: `${raw} isn't a valid URL`,
			why: "The app URL needs a protocol and host, like http://localhost:3000.",
			fix: `${opts.rerun} --url http://localhost:3000`,
			exit: EXIT.usage,
		});
	}
	// Mirrors Senly: a URL that already has a path is the full API URL, otherwise the base path is appended.
	const apiURL =
		url.pathname === "/"
			? `${url.origin}${loaded.basePath.replace(/\/+$/, "")}`
			: `${url.origin}${url.pathname.replace(/\/+$/, "")}`;

	const { options } = loaded.instance;
	const configured =
		"secret" in options && typeof options.secret === "string"
			? options.secret
			: undefined;
	const secret =
		configured ||
		process.env.SENLY_WEBHOOK_SECRET ||
		process.env.WEBHOOK_SECRET ||
		undefined;

	const rerun =
		opts.url === undefined
			? opts.rerun
			: `${opts.rerun} --url ${quote(opts.url)}`;
	return { apiURL, origin: url.origin, secret, rerun };
};

/** What went wrong in a failed connection. Node reports localhost as an AggregateError with an empty message. */
const connectionFailure = (error: unknown): string => {
	if (error instanceof AggregateError) {
		const reasons = [...new Set(error.errors.map(connectionFailure))].filter(
			Boolean,
		);
		if (reasons.length > 0) return reasons.join("; ");
	}
	if (!(error instanceof Error)) return String(error);
	if (error.message !== "") return error.message;
	return "code" in error && typeof error.code === "string" ? error.code : "";
};

/** Calls a Senly route on the app with the instance secret; a connection failure becomes a CliError. */
export const callApp = async (
	app: DevApp,
	path: string,
	init: {
		method?: "GET" | "POST";
		body?: object;
		headers?: Record<string, string>;
		signal?: AbortSignal;
	} = {},
): Promise<Response> => {
	const headers = new Headers(init.headers);
	if (app.secret !== undefined)
		headers.set("authorization", `Bearer ${app.secret}`);
	if (init.body !== undefined) headers.set("content-type", "application/json");
	try {
		return await fetch(`${app.apiURL}${path}`, {
			method: init.method ?? "GET",
			headers,
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
			signal: init.signal,
		});
	} catch (error) {
		if (init.signal?.aborted) throw error;
		const cause =
			error instanceof Error && error.cause !== undefined ? error.cause : error;
		throw new CliError({
			code: "APP_UNREACHABLE",
			message: `Couldn't reach your app at ${app.origin}`,
			why:
				connectionFailure(cause) ||
				"The connection failed without an error message.",
			fix: `start your dev server, then run ${app.rerun}`,
		});
	}
};

/** The parsed JSON body, or undefined when the body isn't JSON. */
export const readJson = async (response: Response): Promise<unknown> => {
	try {
		return await response.json();
	} catch {
		return undefined;
	}
};

/** The message from a Senly error body (`{ error: { message } }`), or the HTTP status. */
export const apiErrorMessage = (response: Response, body: unknown): string => {
	if (
		typeof body === "object" &&
		body !== null &&
		"error" in body &&
		typeof body.error === "object" &&
		body.error !== null &&
		"message" in body.error &&
		typeof body.error.message === "string"
	)
		return body.error.message;
	return `Your app answered HTTP ${response.status}.`;
};

const isTunnelStatus = (value: unknown): value is TunnelStatus => {
	if (typeof value !== "object" || value === null || !("state" in value))
		return false;
	switch (value.state) {
		case "disabled":
		case "connecting":
			return true;
		case "connected":
			return "url" in value && typeof value.url === "string";
		case "error":
			return "message" in value && typeof value.message === "string";
		default:
			return false;
	}
};

/** Reads the tunnel status and throws, with `exit`, unless it is connected. */
export const requireConnectedTunnel = async (
	app: DevApp,
	exit: 1 | 3,
): Promise<ConnectedTunnel> => {
	const response = await callApp(app, "/tunnel/status");
	const body = await readJson(response);
	if (response.status === 404) {
		throw new CliError({
			code: "TUNNEL_DISABLED",
			message: "The tunnel isn't enabled",
			why: `Your app has no tunnel route at ${app.apiURL}/tunnel/status, so payment callbacks can't reach it.`,
			fix: cli("init", "--tunnel"),
			exit,
		});
	}
	if (!response.ok || !isTunnelStatus(body)) {
		throw new CliError({
			code: "TUNNEL_STATUS_UNKNOWN",
			message: "Couldn't read the tunnel status",
			why: response.ok
				? `${app.apiURL}/tunnel/status didn't return a tunnel status.`
				: apiErrorMessage(response, body),
			fix: cli("doctor"),
			exit,
		});
	}
	switch (body.state) {
		case "connected":
			return body;
		case "disabled":
			throw new CliError({
				code: "TUNNEL_DISABLED",
				message: "The tunnel isn't enabled",
				why: "Your app reports the tunnel as off. It runs in development once the tunnel settings are in .env.",
				fix: `set ${TUNNEL_KEYS.join(", ")} in .env, restart your dev server, then run ${app.rerun}`,
				exit,
			});
		case "connecting":
			throw new CliError({
				code: "TUNNEL_CONNECTING",
				message: "The tunnel isn't connected yet",
				why: "It's still starting, which takes a few seconds after the dev server boots.",
				fix: `wait a few seconds, then run ${app.rerun}`,
				exit,
			});
		case "error":
			throw new CliError({
				code: "TUNNEL_ERROR",
				message: "The tunnel failed to connect",
				why: body.message,
				fix: cli("doctor"),
				exit,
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

/** Formats an amount in minor units, e.g. 150000 KES as `KES 1,500.00`. */
export const formatAmount = (amount: number, currency?: string): string => {
	if (currency === undefined) return String(amount);
	const digits = fractionDigits(currency);
	const major = (amount / 10 ** digits).toLocaleString("en-US", {
		minimumFractionDigits: digits,
		maximumFractionDigits: digits,
	});
	return `${currency} ${major}`;
};

/**
 * Runs `task` behind a spinner: `done` names the result on success. On failure the spinner clears and the error
 * propagates, so the error itself is the one failure line.
 */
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
