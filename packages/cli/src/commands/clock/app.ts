import { resolve } from "node:path";

import type { ArgsDef } from "citty";

import { discoverConfig } from "../../core/config";
import {
	callApp,
	type DevApp,
	readJson,
	resolveDevApp,
} from "../../core/dev-app";
import { CliError, EXIT } from "../../core/errors";
import { sharedArgs } from "../../core/flags";
import type { Output } from "../../core/output";
import {
	type ClockErrorContext,
	type ClockFailure,
	clockApiError,
	iso,
} from "./errors";

export interface TestClock {
	id: string;
	object: "test_clock";
	name: string;
	frozen_time: number;
	status: "READY" | "ADVANCING" | "FAILED";
	advance_target: number | null;
	failure: ClockFailure | null;
	outcome_queue: { kind: "payment" | "refund"; outcome: string }[];
	created_at: number;
	updated_at: number;
}

export const clockArgs = {
	...sharedArgs,
	url: {
		type: "string",
		description: "Your running app's URL (default: baseURL from the config)",
		valueHint: "url",
	},
} as const satisfies ArgsDef;

export const idArg = {
	type: "positional",
	description: "The test clock id (clock_...)",
	required: true,
} as const;

/** Loads the billing config and finds the dev app, refusing outside development. `rerun` is the command as typed. */
export const connect = async (
	args: { cwd?: string; config?: string; url?: string },
	rerun: string,
): Promise<DevApp> => {
	const loaded = await discoverConfig({
		cwd: resolve(args.cwd ?? process.cwd()),
		config: args.config,
	});
	// Checked after the config load, which reads NODE_ENV from .env when the shell doesn't set it.
	// Unset is allowed: dev servers such as `next dev` set NODE_ENV inside the app process only.
	const nodeEnv = process.env.NODE_ENV;
	if (nodeEnv && nodeEnv !== "development" && nodeEnv !== "dev") {
		throw new CliError({
			code: "PRODUCTION",
			message: "clock only runs in development",
			why: `NODE_ENV is ${nodeEnv}, and Senly runs test clocks only when NODE_ENV is development.`,
			fix: `NODE_ENV=development ${rerun}`,
			exit: EXIT.refused,
		});
	}
	return resolveDevApp(loaded, { url: args.url, rerun });
};

export const clockRequest = async <T>(
	app: DevApp,
	path: string,
	init: { method: "GET" | "POST" | "DELETE"; body?: object },
	known: ClockErrorContext = {},
): Promise<T> => {
	const response = await callApp(app, path, init);
	const body = await readJson(response);
	if (!response.ok) throw clockApiError(response, body, app.rerun, known);
	// SAFETY: a 2xx from Senly's test clock routes carries the documented resource.
	return body as T;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

/** Unix seconds for an ISO date such as 2030-01-31 or 2030-01-31T09:00:00Z, or null when `raw` isn't one. */
export const parseIsoDate = (raw: string): number | null => {
	if (!ISO_DATE.test(raw)) return null;
	const ms = Date.parse(raw);
	return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
};

export const clockPath = (id: string, action?: string): string =>
	`/test_clocks/${encodeURIComponent(id)}${action === undefined ? "" : `/${action}`}`;

export const showClock = (output: Output, clock: TestClock): void => {
	output.table([
		["id", clock.id],
		["name", clock.name],
		["time", iso(clock.frozen_time)],
		["status", clock.status],
		...(clock.advance_target === null
			? []
			: [["advancing to", iso(clock.advance_target)]]),
	]);
};
