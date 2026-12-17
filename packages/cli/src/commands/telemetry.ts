import {
	getTelemetrySettingsPath,
	readAnonymousId,
	resolveTelemetryConfig,
	setTelemetryEnabled,
	type TelemetryDecision,
} from "@senly/telemetry";

import { CliError } from "../core/errors";
import { plain } from "../core/redact";
import { cli } from "../core/runner";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";

const REASONS = {
	"do-not-track": "DO_NOT_TRACK is set",
	"env-disabled": "SENLY_TELEMETRY turns it off",
	"option-disabled": "createSenly turns it off",
	"user-disabled": `turned off with ${cli("telemetry", "disable")}`,
	"env-enabled": "SENLY_TELEMETRY turns it on",
	"test-environment": "a test runner is running",
	default: "on by default",
} satisfies Record<TelemetryDecision, string>;

const describe = (enabled: boolean, reason: TelemetryDecision): string =>
	`Telemetry is ${enabled ? "on" : "off"}: ${REASONS[reason]}.`;

const REASON_NAMES = Object.keys(REASONS);

const telemetrySchema = {
	enabled: t.boolean("Whether telemetry is sent"),
	reason: t.enum(REASON_NAMES, "What decided it"),
};

const status = defineCommand({
	name: "status",
	summary: "Show whether telemetry is on, and why",
	examples: ["npx @senly/cli telemetry status"],
	result: t.object({
		telemetry: t.object({
			...telemetrySchema,
			anonymousId: t.nullable(t.string("Stored anonymous id")),
			endpoint: t.string("Where events are sent"),
		}),
	}),
	run: async ({ output }) => {
		const { enabled, reason, endpoint } = await resolveTelemetryConfig();
		const anonymousId = (await readAnonymousId()) ?? null;
		output.progress(describe(enabled, reason));
		output.table(
			["Setting", "Value"],
			[
				["anonymous id", anonymousId ?? "none yet"],
				["endpoint", plain(endpoint)],
			],
		);
		return { json: { telemetry: { enabled, reason, anonymousId, endpoint } } };
	},
});

const toggle = (enabled: boolean) =>
	defineCommand({
		name: enabled ? "enable" : "disable",
		summary: enabled
			? "Turn anonymous telemetry on for this machine"
			: "Turn anonymous telemetry off for this machine",
		examples: [`npx @senly/cli telemetry ${enabled ? "enable" : "disable"}`],
		result: t.object({
			telemetry: t.object(telemetrySchema),
			outcome: t.enum(["updated", "unchanged"]),
		}),
		run: async ({ output }) => {
			const before = await resolveTelemetryConfig();
			if (!(await setTelemetryEnabled(enabled))) {
				const path = await getTelemetrySettingsPath();
				throw new CliError({
					reason: "settings_not_saved",
					message: "Couldn't save the telemetry setting.",
					rows: [
						path === null
							? ["Cause", "this system has no settings folder"]
							: ["File", `${path} isn't writable`],
					],
					fix: {
						text: "Set it in the environment instead:",
						command: enabled
							? "unset DO_NOT_TRACK SENLY_TELEMETRY"
							: "export SENLY_TELEMETRY=0",
					},
					data: { enabled },
				});
			}
			const config = await resolveTelemetryConfig();
			const matches = config.enabled === enabled;
			const state = enabled ? "on" : "off";
			if (matches) output.success(`Telemetry is ${state}.`);
			return {
				json: {
					telemetry: { enabled: config.enabled, reason: config.reason },
					outcome:
						before.enabled === config.enabled && before.reason === config.reason
							? "unchanged"
							: "updated",
				},
				warnings: matches
					? []
					: [
							{
								reason: "telemetry_overridden",
								message: describe(config.enabled, config.reason),
							},
						],
			};
		},
	});

const enable = toggle(true);
const disable = toggle(false);

export default defineCommand({
	name: "telemetry",
	summary: "Show, turn on or turn off usage telemetry",
	group: "Settings",
	examples: [
		"npx @senly/cli telemetry status",
		"npx @senly/cli telemetry disable",
	],
	commands: {
		status: {
			summary: status.summary,
			load: async () => status,
		},
		enable: {
			summary: enable.summary,
			load: async () => enable,
		},
		disable: {
			summary: disable.summary,
			load: async () => disable,
		},
	},
});
