import { setTimeout as sleep } from "node:timers/promises";

import { inspectProviders } from "@senly/core";
import { cliWebhookSecret, signsWithInstanceKey } from "@senly/core/security";
import { findWebhookSecretProblem } from "@senly/webhooks";

import { reportCancel } from "../core/abort";
import { requireMatchingCore } from "../core/app-version";
import { discoverConfig, providerSettings } from "../core/config";
import {
	apiErrorAgent,
	apiErrorMessage,
	callApp,
	type DevApp,
	formatAmount,
	readJson,
	requireConnectedTunnel,
	resolveDevApp,
	shorten,
	withSpinner,
} from "../core/dev-app";
import { formatDuration, parseTimeout } from "../core/duration";
import { CliError } from "../core/errors";
import { plain } from "../core/redact";
import { cli, quote } from "../core/runner";
import { createSseParser } from "../core/sse";
import { type CommandResult, defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import {
	backoffMs,
	forwardEvents,
	lostConnection,
	MISSED_EVENTS_WARNING,
	type ReconnectPolicy,
} from "./listen-forward";

type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };

type Fields = { [key: string]: JsonValue };

export const reconnect: ReconnectPolicy = {
	baseMs: 1000,
	maxMs: 30_000,
	giveUpMs: 300_000,
};

const LABEL_WIDTH = 19;

const LABELS = new Map([
	["tunnel.connected", "Tunnel connected"],
	["tunnel.disconnected", "Tunnel disconnected"],
	["tunnel.callback_queued", "Callback queued"],
	["tunnel.callback_replayed", "Callback replayed"],
	["tunnel.callback_refused", "Callback refused"],
	["tunnel.callback_expired", "Callback expired"],
	["tunnel.callback_dropped", "Callback dropped"],
	["tunnel.page_while_down", "Page while down"],
	["payment.attempt_started", "Attempt started"],
	["payment.prompt_requested", "Prompt requested"],
	["payment.prompt_accepted", "Prompt accepted"],
	["payment.prompt_rejected", "Prompt rejected"],
	["payment.prompt_unconfirmed", "Prompt unconfirmed"],
	["payment.transfer_detected", "Transfer detected"],
	["payment.transfer_confirmed", "Transfer confirmed"],
	["payment.callback_received", "Callback received"],
	["payment.verified", "Verified"],
	["payment.retry_scheduled", "Retry scheduled"],
	["payment.succeeded", "Payment succeeded"],
	["payment.failed", "Payment failed"],
	["payment.cancelled", "Payment cancelled"],
]);

const flowLabel = (event: string, fields: Fields): string => {
	const flow = text(fields, "flow");
	if (flow === "PAYER_TRANSFER") {
		if (event === "payment.prompt_requested") return "Transfer requested";
		if (event === "payment.prompt_accepted") return "Transfer ready";
		if (event === "payment.prompt_rejected") return "Transfer rejected";
		if (event === "payment.prompt_unconfirmed") return "Transfer unconfirmed";
	}
	return LABELS.get(event) ?? event;
};

const verifiedMessage = (outcome: string, source: string): string => {
	switch (outcome) {
		case "succeeded":
			return `${source} confirmed the payment`;
		case "failed":
			return `${source} reported the payment failed`;
		case "pending":
			return `${source} has no final result yet`;
		case "unavailable":
			return `${source} did not answer the status check`;
		default:
			return `${source} returned the status ${outcome}`;
	}
};

const isNonEmptyString = (value: JsonValue | undefined): value is string =>
	Object.prototype.toString.call(value) === "[object String]" && value !== "";

const isFiniteNumber = (value: JsonValue | undefined): value is number =>
	Number.isFinite(value);

const isFields = (value: unknown): value is Fields =>
	Object.prototype.toString.call(value) === "[object Object]";

const isJsonFields = (value: JsonValue | undefined): value is Fields =>
	Object.prototype.toString.call(value) === "[object Object]";

const text = (fields: Fields, key: string): string | undefined => {
	const value = fields[key];
	return isNonEmptyString(value) ? value : undefined;
};

const count = (fields: Fields, key: string): number | undefined => {
	const value = fields[key];
	return isFiniteNumber(value) ? value : undefined;
};

const parseFields = (raw: string): Fields => {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return {};
	}
	return isFields(value) ? value : {};
};

const formatLatency = (ms: number): string =>
	ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

const formatTime = (at: string | undefined): string => {
	const date = new Date(at ?? "");
	return Number.isNaN(date.getTime())
		? "--:--:--"
		: date.toTimeString().slice(0, 8);
};

const describeError = (error: JsonValue | undefined): string | undefined => {
	if (!isJsonFields(error)) return undefined;
	const code = text(error, "code");
	const body = [text(error, "message"), text(error, "action")]
		.filter((part) => part !== undefined)
		.join(" ");
	if (code === undefined) return body || undefined;
	return body ? `${code}: ${body}` : code;
};

const describe = (event: string, fields: Fields): (string | undefined)[] => {
	const amountValue = count(fields, "amount");
	const amount =
		amountValue === undefined
			? undefined
			: formatAmount(amountValue, text(fields, "currency"));
	const latencyMs = count(fields, "latencyMs");
	const reference = text(fields, "reference");
	const flow = text(fields, "flow");
	const network = text(fields, "network") ?? text(fields, "provider");
	const source = network ?? "Provider";
	switch (event) {
		case "tunnel.connected":
			return [text(fields, "url")];
		case "tunnel.disconnected": {
			const retryInMs = count(fields, "retryInMs");
			return [
				retryInMs === undefined
					? undefined
					: `Reconnecting in ${Math.max(1, Math.round(retryInMs / 1000))}s`,
			];
		}
		case "tunnel.callback_replayed":
			return [
				text(fields, "path"),
				`first arrived ${formatTime(text(fields, "arrivedAt"))}`,
			];
		case "tunnel.callback_queued":
			return [text(fields, "path"), "waiting for the app to start"];
		case "tunnel.callback_refused": {
			const ip = text(fields, "ip");
			const reason = text(fields, "reason") ?? "source IP not allowed";
			return [ip && `from ${ip}`, text(fields, "path"), reason];
		}
		case "tunnel.callback_expired":
			return [text(fields, "path"), "dropped after 7 days in the queue"];
		case "tunnel.callback_dropped":
			return [text(fields, "path"), "dropped because the queue was full"];
		case "tunnel.page_while_down": {
			const method = text(fields, "method");
			const path = text(fields, "path");
			return [
				[method, path].filter(Boolean).join(" ") || undefined,
				"the app was not running",
			];
		}
		case "payment.attempt_started":
		case "payment.prompt_requested": {
			const payer = text(fields, "payer") ?? text(fields, "phone");
			const paymentIntentId = text(fields, "paymentIntentId");
			const checkoutSessionId = text(fields, "checkoutSessionId");
			const target =
				flow === "PAYER_TRANSFER"
					? [amount, network && `on ${network}`, payer && `from ${payer}`]
					: [amount, payer && `to ${payer}`, network && `on ${network}`];
			return [
				target.filter(Boolean).join(" ") || undefined,
				paymentIntentId && `payment ${paymentIntentId}`,
				checkoutSessionId && `checkout ${checkoutSessionId}`,
			];
		}
		case "payment.prompt_accepted":
			return [
				flow === "PAYER_TRANSFER"
					? `${source} transfer instructions ready`
					: `${source} sent the payment prompt`,
			];
		case "payment.prompt_rejected":
			return [
				describeError(fields.error) ??
					(flow === "PAYER_TRANSFER"
						? `${source} could not prepare the transfer`
						: `${source} did not send the payment prompt`),
			];
		case "payment.prompt_unconfirmed":
			return [
				describeError(fields.error) ??
					(flow === "PAYER_TRANSFER"
						? `${source} did not confirm the transfer request`
						: `${source} did not confirm the prompt request`),
			];
		case "payment.transfer_detected":
			return [
				amount,
				network && `on ${network}`,
				reference && `ref ${reference}`,
			];
		case "payment.transfer_confirmed":
			return [
				amount,
				network && `on ${network}`,
				reference && `receipt ${reference}`,
			];
		case "payment.callback_received":
			return [
				latencyMs === undefined
					? undefined
					: flow === "PAYER_TRANSFER"
						? `${formatLatency(latencyMs)} after the attempt started`
						: `${formatLatency(latencyMs)} after the prompt`,
			];
		case "payment.verified": {
			const outcome = text(fields, "outcome");
			return [
				outcome === undefined ? undefined : verifiedMessage(outcome, source),
			];
		}
		case "payment.retry_scheduled": {
			const attempt = count(fields, "attempt");
			const maxAttempts = count(fields, "maxAttempts");
			const nextAttemptAt = text(fields, "nextAttemptAt");
			const check =
				attempt === undefined || maxAttempts === undefined
					? ""
					: ` (check ${attempt} of ${maxAttempts})`;
			return [
				nextAttemptAt === undefined
					? `Next status check scheduled${check}`
					: `Next status check at ${formatTime(nextAttemptAt)}${check}`,
			];
		}
		case "payment.succeeded":
			return [
				amount,
				reference && `receipt ${reference}`,
				latencyMs === undefined ? undefined : formatLatency(latencyMs),
			];
		case "payment.failed":
		case "payment.cancelled":
			return [amount, describeError(fields.error)];
		default:
			return [];
	}
};

const formatEvent = (event: string, fields: Fields): string => {
	const parts = describe(event, fields);
	const paymentIntentId = text(fields, "paymentIntentId");
	if (paymentIntentId !== undefined && event !== "payment.prompt_requested")
		parts.push(shorten(paymentIntentId, "pi_"));
	const details = parts.filter((part) => part).join(" · ");
	return `${formatTime(text(fields, "at"))}  ${flowLabel(event, fields).padEnd(LABEL_WIDTH)}  ${details}`.trimEnd();
};

const rejectStatus = (app: DevApp, response: Response): void => {
	if (response.status === 401) {
		throw new CliError({
			reason: "secret_rejected",
			message:
				"Can't open the event stream. The app rejected the instance secret.",
			rows: [["Needs", "SENLY_SECRET in .env to match the app's secret"]],
			fix: { text: "Set the secret in .env, then run:", command: app.rerun },
		});
	}
	if (response.status === 404) {
		throw new CliError({
			reason: "events_unavailable",
			message:
				"Can't open the event stream. The app isn't streaming payment events.",
			rows: [["Needs", "NODE_ENV=development on the app"]],
			fix: {
				text: "Restart the dev server with NODE_ENV=development, then run:",
				command: app.rerun,
			},
		});
	}
};

const listenWindow = (
	raw: string | undefined,
	ci: boolean,
	rerun: string,
): number | undefined => {
	if (raw === undefined) {
		if (!ci) return undefined;
		throw new CliError({
			reason: "timeout_required",
			message: "Can't listen in CI without --timeout.",
			rows: [["Expected", "a duration such as 30s or 2m"]],
			fix: {
				text: "Listen for 2 minutes with:",
				command: `${rerun} --timeout 2m`,
			},
		});
	}
	return parseTimeout(raw, {
		text: "Listen for 2 minutes with:",
		command: `${rerun} --timeout 2m`,
	});
};

const forwardTarget = (raw: string, rerun: string): string => {
	let url: URL | undefined;
	try {
		url = new URL(raw);
	} catch {
		url = undefined;
	}
	if (url?.protocol !== "http:" && url?.protocol !== "https:") {
		throw new CliError({
			reason: "invalid_url",
			message: `Can't forward events to ${plain(raw)}. It isn't an http or https URL.`,
			rows: [
				[
					"Expected",
					"an http or https URL, such as http://localhost:3000/webhooks",
				],
			],
			fix: {
				text: "Run:",
				command: `${rerun} --forward-to http://localhost:3000/webhooks`,
			},
			data: { url: plain(raw) },
		});
	}
	return raw;
};

export default defineCommand({
	name: "listen",
	summary: "Forward webhook events to the app",
	options: {
		url: {
			type: "string",
			hint: "<URL>",
			summary: "Use this app URL instead of baseURL from the billing file",
		},
		"forward-to": {
			type: "string",
			hint: "<URL>",
			summary: "Send each new event to this URL, signed like a delivery",
		},
		secret: {
			type: "string",
			hint: "<VALUE>",
			summary:
				"Sign forwarded events with this whsec_ secret instead of the CLI signing secret",
		},
		timeout: {
			type: "string",
			hint: "<DURATION>",
			summary: "Stop listening after this long, such as 30s or 2m",
		},
	},
	examples: [
		"npx @senly/cli listen",
		"npx @senly/cli listen --forward-to http://localhost:3000/webhooks",
		"npx @senly/cli listen --json --url http://localhost:3000",
	],
	notes: [
		"Prints one line per event on stderr; with --json, one JSON object per line on stdout.",
		"Without --secret, --forward-to signs with a whsec_ secret derived from SENLY_SECRET, printed when forwarding starts; the receiver verifies with it.",
		"Runs until Ctrl+C, then exits 130, or until --timeout, then exits 0. In CI, --timeout is required.",
		"Reconnects with a wait that doubles up to 30 seconds, warns once per outage that events can be missed, and fails after 5 minutes without a connection.",
	],
	context: ["billing-file", "app"],
	result: t.object({
		event: t.string("Event type, listening, forwarded or forward_failed"),
		id: t.optional(t.string("Event id")),
		at: t.optional(t.string("Event time")),
		type: t.optional(t.string("Forwarded event type")),
		status: t.optional(t.integer("HTTP status of the forward target")),
		latencyMs: t.optional(t.number("Time the target took")),
		error: t.optional(t.any("Failure of the forward or of the payment")),
		callbackUrl: t.optional(t.string("Public callback URL")),
		callbacks: t.optional(
			t.array(
				t.object({
					registration: t.string(),
					name: t.string(),
					method: t.enum(["GET", "POST"]),
					url: t.string(),
				}),
			),
		),
		forwardTo: t.optional(t.string("Forward target URL")),
		secret: t.optional(
			t.string("whsec_ secret that signs forwarded events, without --secret"),
		),
	}),
	run: async ({ options, cwd, output, mode, signal: runSignal }) => {
		const live = mode.interactive && mode.stdout.tty;
		const forwardTo = options["forward-to"];
		const rerunBase =
			forwardTo === undefined
				? cli("listen")
				: `${cli("listen")} --forward-to ${quote(forwardTo)}`;
		const window = listenWindow(options.timeout, mode.ci, rerunBase);
		const signal =
			window === undefined
				? runSignal
				: AbortSignal.any([runSignal, AbortSignal.timeout(window)]);
		if (live)
			output.intro(forwardTo ? "Forward webhooks" : "Listen for payments");
		const stopped = (): CommandResult => {
			const message = `Stopped listening after ${formatDuration(window ?? 0)}.`;
			if (live) output.outro(message);
			else output.info(message);
			return {
				json: { event: "stopped", reason: "timeout", timeoutMs: window },
			};
		};
		if (forwardTo !== undefined) {
			const target = forwardTarget(forwardTo, cli("listen"));
			const loaded = await discoverConfig({ cwd, config: options.config });
			const app = resolveDevApp(loaded, {
				url: options.url,
				rerun: `${cli("listen")} --forward-to ${quote(forwardTo)}`,
			});
			await requireMatchingCore(cwd, app.rerun);
			const source = options.secret ?? app.secret;
			if (source === undefined) {
				throw new CliError({
					reason: "missing_secret",
					message: "Can't sign forwarded events. No signing secret found.",
					rows: [["Looked in", "--secret, SENLY_SECRET"]],
					fix: {
						text: "Pass the secret:",
						command: `${app.rerun} --secret whsec_...`,
					},
				});
			}
			const own = options.secret !== undefined;
			const problem =
				own &&
				app.secret !== undefined &&
				signsWithInstanceKey(source, app.secret)
					? "signs with the same key as SENLY_SECRET, which never signs webhooks"
					: findWebhookSecretProblem(source);
			if (problem !== undefined) {
				throw new CliError({
					reason: "invalid_secret",
					message:
						"Can't sign forwarded events. The signing secret isn't valid.",
					rows: [["Cause", `${own ? "--secret" : "SENLY_SECRET"} ${problem}`]],
					fix: own
						? {
								text: "Pass a valid secret:",
								command: `${app.rerun} --secret whsec_...`,
							}
						: {
								text: "Set SENLY_SECRET in .env to the app's secret, then run:",
								command: app.rerun,
							},
				});
			}
			reportCancel({ state: "Stopped forwarding." });
			await forwardEvents({
				app,
				output,
				target,
				secret: own ? source : cliWebhookSecret(source),
				showSecret: !own,
				signal,
				reconnect,
			});
			return stopped();
		}
		const loaded = await discoverConfig({ cwd, config: options.config });
		const app = resolveDevApp(loaded, {
			url: options.url,
			rerun: cli("listen"),
		});
		await requireMatchingCore(cwd, app.rerun);
		const tunnel = await withSpinner(
			output,
			"Checking the tunnel",
			() => requireConnectedTunnel(app),
			() => "Tunnel connected",
		);
		if (app.secret === undefined) {
			throw new CliError({
				reason: "missing_secret",
				message: "Can't stream payment events. No instance secret found.",
				rows: [["Looked in", "SENLY_SECRET, in .env"]],
				fix: {
					text: "Add SENLY_SECRET to .env, then run:",
					command: app.rerun,
				},
			});
		}

		const report = await inspectProviders({
			...providerSettings(loaded),
			baseURL: tunnel.url,
			basePath: new URL(app.apiURL).pathname,
			plugins: [],
		});
		const callbacks = report.providers.flatMap(({ key, callbacks }) =>
			(callbacks ?? []).flatMap(({ name, method, url, automatic }) =>
				automatic ? [] : [{ registration: key, name, method, url }],
			),
		);
		const callbackUrl = callbacks.length === 1 ? callbacks[0]?.url : undefined;
		for (const { registration, name, method, url } of callbacks)
			output.note(url, `${registration} / ${name} (${method})`);
		reportCancel({ state: "Stopped listening." });

		let lastEventId: string | undefined;
		let dropped = false;
		let failures = 0;
		let downSince = 0;
		let listening = false;
		{
			while (!signal.aborted) {
				const reconnecting = dropped;
				let delivered = false;
				let response: Response | undefined;
				try {
					response = await callApp(app, "/tunnel/events", {
						headers:
							lastEventId === undefined
								? { accept: "text/event-stream" }
								: {
										accept: "text/event-stream",
										"last-event-id": lastEventId,
									},
						signal,
					});
				} catch (error) {
					if (signal.aborted) break;
					if (!reconnecting) throw error;
				}
				if (response !== undefined) rejectStatus(app, response);
				if (
					!reconnecting &&
					response !== undefined &&
					(!response.ok || response.body === null)
				) {
					const body = await readJson(response);
					throw new CliError({
						reason: "events_failed",
						message: "Couldn't open the event stream.",
						rows: [["App said", plain(apiErrorMessage(response, body))]],
						fix: { text: "Check the setup with:", command: cli("doctor") },
						agent: apiErrorAgent(body),
					});
				}

				if (response?.ok && response.body !== null) {
					if (!listening) {
						listening = true;
						if (live) output.success(`Connected to ${app.origin}`);
						output.info("Listening for payments. Press Ctrl+C to stop.");
						if (output.json)
							output.print(
								JSON.stringify({ event: "listening", callbackUrl, callbacks }),
							);
					}
					const parser = createSseParser();
					const decoder = new TextDecoder();
					const reader = response.body.getReader();
					try {
						for (;;) {
							const { done, value } = await reader.read();
							if (done) break;
							delivered = true;
							if (dropped) {
								dropped = false;
								failures = 0;
								output.success("Reconnected to the app.");
							}
							for (const message of parser.push(
								decoder.decode(value, { stream: true }),
							)) {
								const fields = parseFields(message.data);
								if (output.json)
									output.print(
										JSON.stringify({ event: message.event, ...fields }),
									);
								else output.info(plain(formatEvent(message.event, fields)));
							}
							lastEventId = parser.lastEventId ?? lastEventId;
						}
					} catch {
						// A broken stream is handled like a closed one: reconnect below.
					}
				}
				if (signal.aborted) break;

				if (!dropped) {
					dropped = true;
					downSince = Date.now();
					output.warn(MISSED_EVENTS_WARNING);
				}
				if (reconnecting && !delivered) failures += 1;
				if (Date.now() - downSince >= reconnect.giveUpMs) {
					throw new CliError({
						reason: "stream_closed",
						message: lostConnection(reconnect, "event stream"),
						fix: {
							text: "Start the dev server, then run:",
							command: app.rerun,
						},
					});
				}
				const delay = backoffMs(reconnect, failures);
				if (live)
					output.info(`Retry ${failures + 1} in ${formatDuration(delay)}`);
				await sleep(delay, undefined, {
					signal,
				}).catch(() => {});
			}
		}

		return stopped();
	},
});
