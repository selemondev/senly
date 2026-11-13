import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { findWebhookSecretProblem } from "@senly/webhooks";
import { defineCommand } from "citty";

import { discoverConfig } from "../core/config";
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
import { CliError, EXIT } from "../core/errors";
import { sharedArgs } from "../core/flags";
import { createOutput } from "../core/output";
import { cli, quote } from "../core/runner";
import { createSseParser } from "../core/sse";
import { noteRun } from "../core/telemetry";
import { forwardEvents } from "./listen-forward";

type Fields = Record<string, unknown>;

/** Pause and attempt limit for reconnecting a dropped event stream. */
export const reconnect = { delayMs: 1000, attempts: 10 };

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
	["payment.prompt_requested", "Prompt requested"],
	["payment.prompt_accepted", "Prompt accepted"],
	["payment.prompt_rejected", "Prompt rejected"],
	["payment.prompt_unconfirmed", "Prompt unconfirmed"],
	["payment.callback_received", "Callback received"],
	["payment.verified", "Verified"],
	["payment.retry_scheduled", "Retry scheduled"],
	["payment.succeeded", "Payment succeeded"],
	["payment.failed", "Payment failed"],
	["payment.cancelled", "Payment cancelled"],
]);

const VERIFIED = new Map([
	["succeeded", "M-PESA confirms the payment"],
	["failed", "M-PESA reports the payment failed"],
	["pending", "M-PESA has no final result yet"],
	["unavailable", "M-PESA did not answer the status query"],
]);

const text = (fields: Fields, key: string): string | undefined => {
	const value = fields[key];
	return typeof value === "string" && value !== "" ? value : undefined;
};

const count = (fields: Fields, key: string): number | undefined => {
	const value = fields[key];
	return typeof value === "number" && Number.isFinite(value)
		? value
		: undefined;
};

const parseFields = (raw: string): Fields => {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		return {};
	}
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return {};
	// SAFETY: a non-null, non-array JSON value is a plain object.
	return value as Fields;
};

const formatLatency = (ms: number): string =>
	ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

const formatTime = (at: string | undefined): string => {
	const date = new Date(at ?? "");
	return Number.isNaN(date.getTime())
		? "--:--:--"
		: date.toTimeString().slice(0, 8);
};

const describeError = (error: unknown): string | undefined => {
	if (typeof error !== "object" || error === null) return undefined;
	// SAFETY: checked above to be a non-null object; every field is read as unknown.
	const fields = error as Fields;
	const code = text(fields, "code");
	const body = [text(fields, "message"), text(fields, "action")]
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
			return [ip && `from ${ip}`, text(fields, "path"), "not a Safaricom IP"];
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
		case "payment.prompt_requested": {
			const phone = text(fields, "phone");
			const paymentIntentId = text(fields, "paymentIntentId");
			const checkoutSessionId = text(fields, "checkoutSessionId");
			return [
				[amount, phone && `to ${phone}`].filter(Boolean).join(" ") || undefined,
				paymentIntentId && `payment ${paymentIntentId}`,
				checkoutSessionId && `checkout ${checkoutSessionId}`,
			];
		}
		case "payment.prompt_accepted":
			return ["M-PESA sent the prompt to the phone"];
		case "payment.prompt_rejected":
			return [describeError(fields.error) ?? "M-PESA did not send the prompt"];
		case "payment.prompt_unconfirmed":
			return [
				describeError(fields.error) ??
					"M-PESA did not confirm the prompt request",
			];
		case "payment.callback_received":
			return [
				latencyMs === undefined
					? undefined
					: `${formatLatency(latencyMs)} after the prompt`,
			];
		case "payment.verified": {
			const outcome = text(fields, "outcome");
			return [
				outcome === undefined
					? undefined
					: (VERIFIED.get(outcome) ?? `M-PESA returned the status ${outcome}`),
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
	return `${formatTime(text(fields, "at"))}  ${(LABELS.get(event) ?? event).padEnd(LABEL_WIDTH)}  ${details}`.trimEnd();
};

const rejectStatus = (app: DevApp, response: Response): void => {
	if (response.status === 401) {
		throw new CliError({
			code: "SECRET_REJECTED",
			message: "The app rejected the instance secret",
			why: "SENLY_WEBHOOK_SECRET here doesn't match the secret the app runs with.",
			fix: `set SENLY_WEBHOOK_SECRET in .env to the app's secret, then run ${app.rerun}`,
		});
	}
	if (response.status === 404) {
		throw new CliError({
			code: "EVENTS_UNAVAILABLE",
			message: "The app isn't streaming payment events",
			why: "The event stream only runs when the app's NODE_ENV is development.",
			fix: `restart the dev server with NODE_ENV=development, then run ${app.rerun}`,
		});
	}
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
			code: "INVALID_FORWARD_URL",
			message: `Can't forward events to ${raw}`,
			why: "--forward-to takes an http or https URL, such as the app's webhook route.",
			fix: `${rerun} --forward-to http://localhost:3000/webhooks`,
			exit: EXIT.usage,
		});
	}
	return raw;
};

export default defineCommand({
	meta: {
		name: "listen",
		description:
			"Stream the local app's payment events, or forward its events to a local URL",
	},
	args: {
		...sharedArgs,
		url: {
			type: "string",
			description: "URL of the running app (default: baseURL from the config)",
			valueHint: "url",
		},
		"forward-to": {
			type: "string",
			description:
				"Send each new event to this URL, signed like a webhook delivery",
			valueHint: "url",
		},
		secret: {
			type: "string",
			description:
				"Secret that signs forwarded events, such as a webhook endpoint's whsec_ secret (default: SENLY_WEBHOOK_SECRET)",
			valueHint: "whsec_...",
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const forwardTo = args["forward-to"];
		if (forwardTo !== undefined) {
			const target = forwardTarget(forwardTo, cli("listen"));
			output.intro("Forward events");
			const loaded = await discoverConfig({
				cwd: resolve(args.cwd ?? process.cwd()),
				config: args.config,
			});
			const app = resolveDevApp(loaded, {
				url: args.url,
				rerun: `${cli("listen")} --forward-to ${quote(forwardTo)}`,
			});
			const secret = args.secret ?? app.secret;
			if (secret === undefined) {
				throw new CliError({
					code: "SECRET_MISSING",
					message: "No signing secret found",
					why: "Forwarded events are signed with --secret, or with SENLY_WEBHOOK_SECRET, the app's instance secret.",
					fix: `add SENLY_WEBHOOK_SECRET to .env, or run ${app.rerun} --secret whsec_...`,
				});
			}
			const problem = findWebhookSecretProblem(secret);
			if (problem !== undefined) {
				const source =
					args.secret === undefined ? "The app's instance secret" : "--secret";
				throw new CliError({
					code: "SECRET_INVALID",
					message: "The signing secret isn't valid",
					why: `${source} ${problem}, so it can't sign forwarded events.`,
					fix:
						args.secret === undefined
							? `set SENLY_WEBHOOK_SECRET in .env to the app's whsec_ secret, then run ${app.rerun}`
							: `${app.rerun} --secret whsec_...`,
				});
			}
			const controller = new AbortController();
			const stop = (): void => {
				noteRun({ interrupted: true });
				controller.abort();
			};
			process.once("SIGINT", stop);
			try {
				await forwardEvents({
					app,
					output,
					target,
					secret,
					signal: controller.signal,
					reconnect,
				});
			} finally {
				process.off("SIGINT", stop);
			}
			output.outro("Stopped forwarding.");
			return;
		}
		output.intro("Payment events");
		const loaded = await discoverConfig({
			cwd: resolve(args.cwd ?? process.cwd()),
			config: args.config,
		});
		const app = resolveDevApp(loaded, { url: args.url, rerun: cli("listen") });
		const tunnel = await withSpinner(
			output,
			"Checking the tunnel",
			() => requireConnectedTunnel(app, EXIT.failure),
			() => "Tunnel connected",
		);
		if (app.secret === undefined) {
			throw new CliError({
				code: "SECRET_MISSING",
				message: "No instance secret found",
				why: "The event stream needs SENLY_WEBHOOK_SECRET, the same secret the app runs with.",
				fix: `add SENLY_WEBHOOK_SECRET to .env, then run ${app.rerun}`,
			});
		}

		const callbackUrl = new URL(
			"payment_intents/callback",
			`${tunnel.url.replace(/\/+$/, "")}${new URL(app.apiURL).pathname.replace(/\/+$/, "")}/`,
		).toString();
		output.note(callbackUrl, "Callback URL");
		const controller = new AbortController();
		const { signal } = controller;
		const stop = (): void => {
			noteRun({ interrupted: true });
			controller.abort();
		};
		process.once("SIGINT", stop);

		let lastEventId: string | undefined;
		let dropped = false;
		let failures = 0;
		let listening = false;
		try {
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
						code: "EVENTS_FAILED",
						message: "Couldn't open the event stream",
						why: apiErrorMessage(response, body),
						fix: cli("doctor"),
						agent: apiErrorAgent(body),
					});
				}

				if (response?.ok && response.body !== null) {
					if (!listening) {
						listening = true;
						output.info("Listening for payments. Press Ctrl+C to stop.");
						if (output.json) output.result({ event: "listening", callbackUrl });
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
								if (message.id !== undefined) lastEventId = message.id;
								const fields = parseFields(message.data);
								if (output.json)
									output.result({ event: message.event, ...fields });
								else output.info(formatEvent(message.event, fields));
							}
						}
					} catch {
						// A broken stream is handled like a closed one: reconnect below.
					}
				}
				if (signal.aborted) break;

				if (!dropped) {
					dropped = true;
					output.warn("Connection to the app dropped. Reconnecting.");
				}
				if (reconnecting && !delivered) failures += 1;
				if (failures >= reconnect.attempts) {
					throw new CliError({
						code: "STREAM_CLOSED",
						message: "Lost the connection to the app",
						why: `The event stream stayed closed through ${reconnect.attempts} reconnect attempts.`,
						fix: `start the dev server, then run ${app.rerun}`,
					});
				}
				await sleep(reconnect.delayMs, undefined, { signal }).catch(() => {});
			}
		} finally {
			process.off("SIGINT", stop);
		}

		output.outro("Stopped listening.");
	},
});
