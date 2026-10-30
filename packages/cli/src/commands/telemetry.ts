import {
	getTelemetrySettingsPath,
	readAnonymousId,
	resolveTelemetryConfig,
	setTelemetryEnabled,
	type TelemetryDecision,
} from "@senly/telemetry";
import { defineCommand } from "citty";

import { CliError } from "../core/errors";
import { sharedArgs } from "../core/flags";
import { createOutput } from "../core/output";
import { cli } from "../core/runner";

const args = { json: sharedArgs.json };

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

const status = defineCommand({
	meta: {
		name: "status",
		description: "Show whether telemetry is on, and why",
	},
	args,
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const { enabled, reason, endpoint } = await resolveTelemetryConfig();
		const anonymousId = await readAnonymousId();
		if (output.json) {
			output.result({ enabled, reason, anonymousId, endpoint });
			return;
		}
		output.info(describe(enabled, reason));
		output.table([
			["anonymous id", anonymousId ?? "none yet"],
			["endpoint", endpoint],
		]);
	},
});

const toggle = (enabled: boolean) =>
	defineCommand({
		meta: {
			name: enabled ? "enable" : "disable",
			description: enabled
				? "Turn anonymous telemetry on for this machine"
				: "Turn anonymous telemetry off for this machine",
		},
		args,
		run: async ({ args }) => {
			const output = createOutput({ json: args.json });
			if (!(await setTelemetryEnabled(enabled))) {
				const path = await getTelemetrySettingsPath();
				throw new CliError({
					code: "SETTINGS_NOT_SAVED",
					message: "Couldn't save the telemetry setting",
					why:
						path === null
							? "This system has no settings folder."
							: `${path} isn't writable.`,
					fix: enabled
						? "unset DO_NOT_TRACK and SENLY_TELEMETRY instead"
						: "set SENLY_TELEMETRY=0 in the environment instead",
				});
			}
			const config = await resolveTelemetryConfig();
			if (output.json) {
				output.result({ enabled: config.enabled, reason: config.reason });
				return;
			}
			if (config.enabled === enabled)
				output.success(`Telemetry is ${enabled ? "on" : "off"}.`);
			else output.warn(describe(config.enabled, config.reason));
		},
	});

export default defineCommand({
	meta: {
		name: "telemetry",
		description: "Show, turn on or turn off anonymous usage telemetry",
	},
	subCommands: {
		status,
		enable: toggle(true),
		disable: toggle(false),
	},
});
