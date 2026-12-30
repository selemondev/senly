import { setTimeout as sleep } from "node:timers/promises";

import { WebHookTrigger } from "@senly/shared";
import { webhookDeliveryHeaders } from "@senly/webhooks";

import {
	apiErrorAgent,
	apiErrorMessage,
	callApp,
	connectionFailure,
	type DevApp,
	shorten,
} from "../core/dev-app";
import { formatDuration } from "../core/duration";
import { CliError } from "../core/errors";
import type { Output } from "../core/output";
import { plain } from "../core/redact";
import { cli } from "../core/runner";

export const forwardPoll = { intervalMs: 1000 };

const PAGE_SIZE = 100;
const FORWARD_TIMEOUT_MS = 10_000;
const TYPE_WIDTH = 24;
const LOOKBACK_MS = 5000;

interface ApiEvent {
	id: string;
	object: unknown;
	type: string;
	data: unknown;
	object_type: unknown;
	object_id: unknown;
	api_version: string;
	request_id: unknown;
	created_at: number;
}

interface EventPage {
	events: ApiEvent[];
	hasMore: boolean;
}

type Delivery =
	| { status: number; latencyMs: number }
	| { error: string; latencyMs: number };

const isObject = (value: unknown): value is object =>
	Object.prototype.toString.call(value) === "[object Object]";

const isString = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const isNumber = (value: unknown): value is number =>
	Object.prototype.toString.call(value) === "[object Number]";

// STRUCTURAL: decodes an unparsed HTTP JSON response body from GET /events.
const parsePage = (body: unknown): EventPage | undefined => {
	if (!isObject(body) || !("data" in body) || !Array.isArray(body.data))
		return undefined;
	const events: ApiEvent[] = [];
	const items: unknown[] = body.data;
	for (const item of items) {
		if (
			!isObject(item) ||
			!("id" in item) ||
			!isString(item.id) ||
			!("type" in item) ||
			!isString(item.type) ||
			!("api_version" in item) ||
			!isString(item.api_version) ||
			!("created_at" in item) ||
			!isNumber(item.created_at)
		)
			return undefined;
		events.push({
			id: item.id,
			object: "object" in item ? item.object : "event",
			type: item.type,
			data: "data" in item ? item.data : null,
			object_type: "object_type" in item ? item.object_type : null,
			object_id: "object_id" in item ? item.object_id : null,
			api_version: item.api_version,
			request_id: "request_id" in item ? item.request_id : null,
			created_at: item.created_at,
		});
	}
	const hasMore = "has_more" in body && body.has_more === true;
	if (hasMore && events.length === 0) return undefined;
	return { events, hasMore };
};

const readPage = async (
	app: DevApp,
	query: string,
	signal: AbortSignal,
): Promise<EventPage> => {
	const path = `/events?${query}`;
	let response = await callApp(app, path, { signal });
	if (response.status === 429) {
		const retryAfter = Number(response.headers.get("retry-after"));
		if (
			Number.isSafeInteger(retryAfter) &&
			retryAfter > 0 &&
			retryAfter <= 300
		) {
			await response.body?.cancel();
			await sleep(retryAfter * 1000, undefined, { signal });
			response = await callApp(app, path, { signal });
		}
	}
	let body: unknown;
	try {
		body = await response.json();
	} catch (error) {
		if (signal.aborted) throw error;
		if (!(error instanceof SyntaxError))
			throw new CliError({
				reason: "app_unreachable",
				message:
					"The connection closed before the app sent a complete event list.",
			});
	}
	const page = response.ok ? parsePage(body) : undefined;
	if (page === undefined) {
		throw new CliError({
			reason: "events_failed",
			message: "Couldn't read the app's events.",
			rows: [
				[
					"App said",
					response.ok
						? `${app.apiURL}/events didn't return an event list.`
						: plain(apiErrorMessage(response, body)),
				],
			],
			fix: { text: "Check the setup with:", command: cli("doctor") },
			agent: response.ok ? undefined : apiErrorAgent(body),
		});
	}
	return page;
};

const forwardPage = async (
	app: DevApp,
	after: string | undefined,
	signal: AbortSignal,
): Promise<EventPage> => {
	const query = `limit=${PAGE_SIZE}`;
	if (after !== undefined)
		return readPage(
			app,
			`${query}&ending_before=${encodeURIComponent(after)}`,
			signal,
		);
	let page = await readPage(app, query, signal);
	if (!page.hasMore) return page;
	let oldest = page.events.at(-1);
	while (page.hasMore && oldest) {
		const previous = oldest.id;
		page = await readPage(
			app,
			`${query}&starting_after=${encodeURIComponent(previous)}`,
			signal,
		);
		oldest = page.events.at(-1);
		if (!oldest || previous === oldest.id)
			throw new CliError({
				reason: "events_failed",
				message: "The app did not return the previous page of events.",
			});
	}
	return { events: page.events, hasMore: true };
};

export const targetLabel = (raw: string): string => {
	const url = URL.parse(raw);
	if (!url) return "(invalid URL)";
	url.username = "";
	url.password = "";
	url.search = "";
	url.hash = "";
	return plain(url.href);
};

const deliver = async (
	event: ApiEvent,
	target: string,
	secret: string,
	signal: AbortSignal,
): Promise<Delivery | undefined> => {
	const body = JSON.stringify({
		id: event.id,
		object: event.object,
		type: event.type,
		data: event.data,
		object_type: event.object_type,
		object_id: event.object_id,
		api_version: event.api_version,
		request_id: event.request_id,
		created_at: event.created_at,
	});
	const headers = await webhookDeliveryHeaders({
		secrets: [secret],
		deliveryId: event.id,
		body,
		eventType: event.type,
		apiVersion: event.api_version,
		trigger: WebHookTrigger.SYSTEM,
		attempt: 1,
		endpointId: "listen",
	});
	const started = performance.now();
	try {
		const response = await fetch(target, {
			method: "POST",
			redirect: "manual",
			headers,
			body,
			signal: AbortSignal.any([
				signal,
				AbortSignal.timeout(FORWARD_TIMEOUT_MS),
			]),
		});
		await response.body?.cancel();
		return {
			status: response.status,
			latencyMs: Math.round(performance.now() - started),
		};
	} catch (error) {
		if (signal.aborted) return undefined;
		const cause =
			error instanceof Error && error.cause !== undefined ? error.cause : error;
		return {
			error:
				connectionFailure(cause) ||
				"The connection failed without an error message.",
			latencyMs: Math.round(performance.now() - started),
		};
	}
};

const report = (output: Output, event: ApiEvent, delivery: Delivery): void => {
	if (output.json) {
		output.print(
			JSON.stringify(
				"status" in delivery
					? {
							event: "forwarded",
							id: event.id,
							type: event.type,
							status: delivery.status,
							latencyMs: delivery.latencyMs,
						}
					: {
							event: "forward_failed",
							id: event.id,
							type: event.type,
							error: delivery.error,
						},
			),
		);
		return;
	}
	const time = new Date(event.created_at * 1000).toTimeString().slice(0, 8);
	const head = `${time}  ${event.type.padEnd(TYPE_WIDTH)}  ${shorten(event.id, "evt_")}`;
	if (output.mode.interactive && output.mode.stdout.tty) {
		const duration = formatDuration(delivery.latencyMs);
		if ("status" in delivery) {
			const result = plain(`${head}  HTTP ${delivery.status}  ${duration}`);
			if (delivery.status >= 200 && delivery.status < 300)
				output.success(`Delivered  ${result}`);
			else output.error(`Rejected   ${result}`);
		} else
			output.error(plain(`Failed     ${head}  ${delivery.error}  ${duration}`));
		return;
	}
	output.info(
		"status" in delivery
			? `${head}  ${delivery.status}  ${delivery.latencyMs}ms`
			: `${head}  failed: ${plain(delivery.error)}`,
	);
};

export interface ReconnectPolicy {
	baseMs: number;
	maxMs: number;
	giveUpMs: number;
}

export const backoffMs = (policy: ReconnectPolicy, failures: number): number =>
	Math.min(policy.baseMs * 2 ** failures, policy.maxMs);

export const MISSED_EVENTS_WARNING =
	"Connection to the app dropped. Events sent while it is down can be missed. Reconnecting.";

export const lostConnection = (policy: ReconnectPolicy, what: string): string =>
	`Lost the connection to the app. The ${what} stayed unreachable for ${formatDuration(policy.giveUpMs)}.`;

export const forwardEvents = async (input: {
	app: DevApp;
	output: Output;
	target: string;
	secret: string;
	showSecret: boolean;
	signal: AbortSignal;
	reconnect: ReconnectPolicy;
}): Promise<void> => {
	const { app, output, target, secret, showSecret, signal, reconnect } = input;
	let newest: EventPage;
	try {
		newest = await readPage(app, "limit=1", signal);
	} catch (error) {
		if (signal.aborted) return;
		throw error;
	}
	let cursor = newest.events[0]?.id;
	const forwarded = new Map<string, number>();
	const forwardTo = targetLabel(target);
	if (output.mode.interactive && output.mode.stdout.tty) {
		output.success(`Connected to ${app.origin}`);
		output.rows([["Forward to", forwardTo]]);
		output.info("Waiting for new events. Press Ctrl+C to stop.");
	} else
		output.info(`Forwarding events to ${forwardTo}. Press Ctrl+C to stop.`);
	if (showSecret) output.note(secret, "Signing secret");
	if (output.json)
		output.print(
			JSON.stringify(
				showSecret
					? { event: "listening", forwardTo, secret }
					: { event: "listening", forwardTo },
			),
		);

	let failures = 0;
	let downSince = 0;
	let after = cursor;
	let canAdvance = true;
	const rescanMs = Math.min(LOOKBACK_MS, 5 * forwardPoll.intervalMs);
	let rescanAt = performance.now() + rescanMs;
	while (!signal.aborted) {
		if (!canAdvance && performance.now() >= rescanAt) {
			after = cursor;
			canAdvance = true;
			rescanAt = performance.now() + rescanMs;
		}
		let page: EventPage;
		try {
			page = await forwardPage(app, after, signal);
		} catch (error) {
			if (signal.aborted) return;
			if (!(error instanceof CliError) || error.reason !== "app_unreachable")
				throw error;
			if (failures === 0) {
				downSince = Date.now();
				output.warn(MISSED_EVENTS_WARNING);
			}
			failures += 1;
			if (Date.now() - downSince >= reconnect.giveUpMs) {
				throw new CliError({
					reason: "stream_closed",
					message: lostConnection(reconnect, "event list"),
					rows: error.rows,
					fix: { text: "Start the dev server, then run:", command: app.rerun },
				});
			}
			const delay = backoffMs(reconnect, failures - 1);
			if (output.mode.interactive && output.mode.stdout.tty)
				output.info(`Retry ${failures} in ${formatDuration(delay)}`);
			await sleep(delay, undefined, {
				signal,
			}).catch(() => {});
			continue;
		}
		if (failures > 0) {
			failures = 0;
			output.success("Reconnected to the app.");
		}
		for (const event of page.events.toReversed()) {
			const deliveredAt = forwarded.get(event.id);
			if (
				canAdvance &&
				deliveredAt !== undefined &&
				performance.now() - deliveredAt >= LOOKBACK_MS
			) {
				cursor = event.id;
				forwarded.delete(event.id);
				continue;
			}
			canAdvance = false;
			if (deliveredAt !== undefined) continue;
			const delivery = await deliver(event, target, secret, signal);
			if (delivery === undefined) return;
			report(output, event, delivery);
			forwarded.set(event.id, performance.now());
		}
		after = page.events[0]?.id ?? after;
		if (page.hasMore) continue;
		await sleep(forwardPoll.intervalMs, undefined, { signal }).catch(() => {});
	}
};
