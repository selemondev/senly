import { resolve } from "node:path";

import { defineCommand } from "citty";

import { discoverConfig } from "../core/config";
import {
	apiErrorMessage,
	callApp,
	formatAmount,
	readJson,
	requireConnectedTunnel,
	resolveDevApp,
	withSpinner,
} from "../core/dev-app";
import { CliError, EXIT } from "../core/errors";
import { sharedArgs } from "../core/flags";
import { createOutput } from "../core/output";
import { cli } from "../core/runner";
import { createSseParser, type SseMessage } from "../core/sse";
import { noteRun } from "../core/telemetry";

/** The `data` of a `<basePath>/tunnel/events` frame. `at` is ISO 8601; `amount` is in minor units of `currency`. */
interface TunnelEventData {
	id: string;
	at: string;
	amount?: number;
	currency?: string;
	reference?: string;
	checkoutSessionId?: string;
	latencyMs?: number;
}

// Wide enough for the longest event name, payment.callback_received.
const EVENT_WIDTH = 25;
const AMOUNT_WIDTH = 14;
const REFERENCE_WIDTH = 12;

const formatLatency = (ms: number): string =>
	ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

const formatTime = (at: string): string => {
	const date = new Date(at);
	return Number.isNaN(date.getTime())
		? "--:--:--"
		: date.toTimeString().slice(0, 8);
};

const formatEvent = (message: SseMessage, data: TunnelEventData): string => {
	const cells = [
		formatTime(data.at),
		message.event.padEnd(EVENT_WIDTH),
		(data.amount === undefined
			? ""
			: formatAmount(data.amount, data.currency)
		).padEnd(AMOUNT_WIDTH),
		(data.reference ?? "").padEnd(REFERENCE_WIDTH),
		data.latencyMs === undefined ? "" : formatLatency(data.latencyMs),
	];
	return cells.join("  ").trimEnd();
};

export default defineCommand({
	meta: {
		name: "listen",
		description: "Stream your local app's payment events as they happen",
	},
	args: {
		...sharedArgs,
		url: {
			type: "string",
			description: "Your running app's URL (default: baseURL from the config)",
			valueHint: "url",
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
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
				why: "The event stream needs SENLY_WEBHOOK_SECRET, the same secret your app runs with.",
				fix: `add SENLY_WEBHOOK_SECRET to .env, then run ${app.rerun}`,
			});
		}

		// Built the way Senly builds it, so a base path of "/" doesn't double the slash.
		const callbackUrl = new URL(
			"payment_intents/callback",
			`${tunnel.url.replace(/\/+$/, "")}${new URL(app.apiURL).pathname.replace(/\/+$/, "")}/`,
		).toString();
		output.note(callbackUrl, "Callback URL");
		output.info("Listening for payments. Press Ctrl+C to stop.");
		if (output.json) output.result({ event: "listening", callbackUrl });
		const controller = new AbortController();
		const stop = (): void => {
			noteRun({ interrupted: true });
			controller.abort();
		};
		process.once("SIGINT", stop);
		try {
			const response = await callApp(app, "/tunnel/events", {
				headers: { accept: "text/event-stream" },
				signal: controller.signal,
			});
			if (response.status === 401) {
				throw new CliError({
					code: "SECRET_REJECTED",
					message: "Your app rejected the instance secret",
					why: "SENLY_WEBHOOK_SECRET here doesn't match the secret your app runs with.",
					fix: `set SENLY_WEBHOOK_SECRET in .env to your app's secret, then run ${app.rerun}`,
				});
			}
			if (response.status === 404) {
				throw new CliError({
					code: "EVENTS_UNAVAILABLE",
					message: "Your app isn't streaming payment events",
					why: "The event stream only runs when your app's NODE_ENV is development.",
					fix: `restart your dev server with NODE_ENV=development, then run ${app.rerun}`,
				});
			}
			if (!response.ok || response.body === null) {
				throw new CliError({
					code: "EVENTS_FAILED",
					message: "Couldn't open the event stream",
					why: apiErrorMessage(response, await readJson(response)),
					fix: cli("doctor"),
				});
			}

			const parser = createSseParser();
			const decoder = new TextDecoder();
			const reader = response.body.getReader();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				for (const message of parser.push(
					decoder.decode(value, { stream: true }),
				)) {
					// SAFETY: the tunnel plugin serialises every frame's data from TunnelEventData.
					const data = JSON.parse(message.data) as TunnelEventData;
					if (output.json) output.result({ event: message.event, ...data });
					else output.info(formatEvent(message, data));
				}
			}
		} catch (error) {
			if (!controller.signal.aborted) throw error;
		} finally {
			process.off("SIGINT", stop);
		}

		if (controller.signal.aborted) {
			output.outro("Stopped listening.");
			return;
		}
		throw new CliError({
			code: "STREAM_CLOSED",
			message: "Lost the connection to your app",
			why: "The event stream closed, usually because the dev server restarted or stopped.",
			fix: app.rerun,
		});
	},
});
