import {
	type CliCommandProperties,
	createTelemetry,
	markNoticeShown,
	shouldShowNotice,
} from "@senly/telemetry";

import pkg from "../../package.json" with { type: "json" };
import { cli } from "./runner";

type Detected = Pick<
	CliCommandProperties,
	"framework" | "database" | "redis" | "packageManager" | "agents"
>;

export type RunNote = Partial<Detected> & {
	/** `cancelled` for a declined confirmation; `failure` when the command reports failure without throwing. */
	outcome?: "cancelled" | "failure";
	/** Set when the user stopped the command with Ctrl+C; that run sends nothing. */
	interrupted?: true;
};

/** The seam runCli talks to; tests pass a fake because telemetry is always off under a test runner. */
export interface CliTelemetry {
	shouldShowNotice(): Promise<boolean>;
	markNoticeShown(): Promise<void>;
	send(
		properties: CliCommandProperties,
		cwd: string | undefined,
	): Promise<void>;
}

let note: RunNote = {};

/** Merges what the running command detected or decided into its `cli.command` event. */
export const noteRun = (patch: RunNote): void => {
	note = { ...note, ...patch };
};

/** Returns the current run's notes and clears them for the next run. */
export const takeRunNote = (): RunNote => {
	const taken = note;
	note = {};
	return taken;
};

export const defaultTelemetry: CliTelemetry = {
	shouldShowNotice: () => shouldShowNotice().catch(() => false),
	markNoticeShown: () =>
		markNoticeShown().then(
			() => {},
			() => {},
		),
	send: async (properties, cwd) => {
		const client = await createTelemetry({
			packageName: "@senly/cli",
			senlyVersion: pkg.version,
			cwd,
		});
		client.record("cli.command", properties);
		await client.flush();
	},
};

export const telemetryNotice = (): string =>
	[
		"Senly collects anonymous usage data: commands, flags, package manager, framework, database and runtime.",
		"Customer and payment data are never collected.",
		`Turn it off with ${cli("telemetry", "disable")} or SENLY_TELEMETRY=0.`,
		"Details: https://senly.app/docs/telemetry",
	].join("\n");
