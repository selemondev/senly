import { resolve } from "node:path";

import type { TestClockStatus } from "@senly/shared";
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
	status: TestClockStatus;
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
		description: "URL of the running app (default: baseURL from the config)",
		valueHint: "url",
	},
} as const satisfies ArgsDef;

export const idArg = {
	type: "positional",
	description: "The test clock id (clock_...)",
	required: true,
} as const;

export type ClockApp = DevApp & { billingTimeZone: string | undefined };

export const connect = async (
	args: { cwd?: string; config?: string; url?: string },
	rerun: string,
): Promise<ClockApp> => {
	const loaded = await discoverConfig({
		cwd: resolve(args.cwd ?? process.cwd()),
		config: args.config,
	});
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
	return {
		...resolveDevApp(loaded, { url: args.url, rerun }),
		billingTimeZone: loaded.instance.options.billingTimeZone,
	};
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
