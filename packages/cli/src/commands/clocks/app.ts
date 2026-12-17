import { relative } from "node:path";

import { TestClockStatus } from "@senly/shared";

import { requireMatchingCore } from "../../core/app-version";
import { discoverConfig } from "../../core/config";
import {
	callApp,
	type DevApp,
	readJson,
	resolveDevApp,
} from "../../core/dev-app";
import { CliError, type Row } from "../../core/errors";
import type { Output } from "../../core/output";
import { cli, quote } from "../../core/runner";
import type { ArgsDef, OptionsDef } from "../../framework/command";
import { t } from "../../framework/schema";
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
	outcome_queue: { kind: "payment" | "refund" | "payout"; outcome: string }[];
	created_at: number;
	updated_at: number;
}

export const clockSchema = t.object({
	id: t.string("Test clock ID"),
	object: t.enum(["test_clock"]),
	name: t.string("Label"),
	frozen_time: t.integer("Current time of the clock, in Unix seconds"),
	status: t.enum(Object.values(TestClockStatus)),
	advance_target: t.nullable(t.integer("Time the clock is advancing to")),
	failure: t.nullable(t.any("Why the last advance stopped")),
	outcome_queue: t.array(
		t.object({
			kind: t.enum(["payment", "refund", "payout"]),
			outcome: t.string(),
		}),
		"Queued payment outcomes, in order",
	),
	created_at: t.integer(),
	updated_at: t.integer(),
});

export const clockOptions = {
	url: {
		type: "string",
		hint: "<URL>",
		summary: "Set the URL of the running app",
	},
} as const satisfies OptionsDef;

export const clockArg = {
	clock: { summary: "Test clock ID (clock_...)", required: true },
} as const satisfies ArgsDef;

export type ClockApp = DevApp & { billingTimeZone: string | undefined };

interface Target {
	cwd: string;
	output: Output;
	options: { config: string | undefined; url: string | undefined };
}

export const connect = async (
	target: Target,
	rerun: string,
): Promise<ClockApp> => {
	const loaded = await discoverConfig({
		cwd: target.cwd,
		config: target.options.config,
	});
	const nodeEnv = process.env.NODE_ENV;
	if (nodeEnv !== "development" && nodeEnv !== "dev") {
		throw new CliError({
			reason: "production_app",
			message:
				"Can't use test clocks. They run only when NODE_ENV is development.",
			rows: [["NODE_ENV", nodeEnv ?? "unset"]],
			fix: {
				text: "Run it in development:",
				command: `NODE_ENV=development ${
					target.options.url === undefined
						? rerun
						: `${rerun} --url ${quote(target.options.url)}`
				}`,
			},
			data: { nodeEnv: nodeEnv ?? null },
		});
	}
	const app = resolveDevApp(loaded, { url: target.options.url, rerun });
	await requireMatchingCore(target.cwd, app.rerun);
	target.output.rows([
		["Billing file", relative(target.cwd, loaded.path) || loaded.path],
		["App", app.origin],
	]);
	return {
		...app,
		billingTimeZone: loaded.instance.options.billingTimeZone,
	};
};

export const working = async <T>(
	output: Output,
	label: string,
	task: () => Promise<T>,
): Promise<T> => {
	const spin = output.spinner();
	spin.start(label);
	try {
		return await task();
	} finally {
		spin.clear();
	}
};

export const clockRequest = async <T>(
	app: DevApp,
	path: string,
	init: { method: "GET" | "POST" | "DELETE"; body?: object },
	known: ClockErrorContext = {},
): Promise<T> => {
	const id = known.test_clock_id;
	const response = await callApp(app, path, {
		...init,
		inFlight: {
			state:
				id === undefined
					? "The request was sent, so the app may have changed a test clock."
					: `The request was sent, so the app may have changed test clock ${id}.`,
			fix: {
				text: "Check with:",
				command:
					id === undefined
						? cli("clocks", "list")
						: cli("clocks", "inspect", id),
			},
			data: id === undefined ? {} : { clock: id },
		},
	});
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

export const clockRows = (clock: TestClock): Row[] => [
	["Name", clock.name],
	["Time", iso(clock.frozen_time)],
	["Status", clock.status],
	...(clock.advance_target === null
		? []
		: [["Advancing to", iso(clock.advance_target)] satisfies Row]),
];
