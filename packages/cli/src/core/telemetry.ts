import type { CliCommandProperties } from "@senly/telemetry";

import pkg from "../../package.json" with { type: "json" };
import { DOCS } from "./links";
import { cli } from "./runner";

type Detected = Pick<
	CliCommandProperties,
	"framework" | "database" | "redis" | "packageManager" | "agents"
>;

export type RunNote = Partial<Detected> & {
	outcome?: "cancelled" | "failure";
	interrupted?: true;
};

export interface CliTelemetry {
	shouldShowNotice(): Promise<boolean>;
	markNoticeShown(): Promise<void>;
	send(
		properties: CliCommandProperties,
		cwd: string | undefined,
	): Promise<void>;
}

let note: RunNote = {};

export const noteRun = (patch: RunNote): void => {
	note = { ...note, ...patch };
};

export const takeRunNote = (): RunNote => {
	const taken = note;
	note = {};
	return taken;
};

export const defaultTelemetry: CliTelemetry = {
	shouldShowNotice: async () => {
		const { shouldShowNotice } = await import("@senly/telemetry");
		return shouldShowNotice().catch(() => false);
	},
	markNoticeShown: async () => {
		const { markNoticeShown } = await import("@senly/telemetry");
		await markNoticeShown().catch(() => {});
	},
	send: async (properties, cwd) => {
		const { createTelemetry } = await import("@senly/telemetry");
		const client = await createTelemetry({
			packageName: "@senly/cli",
			senlyVersion: pkg.version,
			cwd,
		});
		client.record("cli.command", properties);
		await client.flush();
	},
};

export const telemetryNotice = (interactive: boolean): string => {
	const off = `Turn it off with ${cli("telemetry", "disable")} or SENLY_TELEMETRY=0.`;
	if (!interactive) {
		return `Senly collects anonymous usage data, never customer or payment data. ${off} Details: ${DOCS}/telemetry`;
	}
	return [
		"Senly collects anonymous usage data: commands, flags, package manager, framework, database and runtime.",
		"Customer and payment data are never collected.",
		off,
		`Details: ${DOCS}/telemetry`,
	].join("\n");
};
