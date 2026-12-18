import { inspectProviders, type ProvidersReport } from "@senly/core";

import { discoverConfig } from "../../core/config";
import { nextStep } from "../../core/errors";
import { cli, projectFlags } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import { projectResolvesPackage, requireProjectPackages } from "../doctor";

type Network = ProvidersReport["providers"][number]["networks"][number];
const stateLabels = {
	active: "Configured",
	incomplete: "Missing settings",
	unset: "Not configured",
	invalid: "Invalid settings",
	mode_blocked: "Mode conflict",
	peer_missing: "Missing package",
	account_pending: "Review account",
} satisfies Record<Network["state"], string>;

const reasonLabel = (reason: Network["reasons"][number]): string => {
	switch (reason.kind) {
		case "missing_variable":
			return [reason.variable, ...(reason.alternatives ?? [])].join(" or ");
		case "invalid_variable":
			return `${reason.variable} (${reason.code})`;
		case "missing_package":
		case "package_load_failed":
			return reason.package;
		case "receiving_account_changed":
			return "Receiving account changed";
		case "test_network_on_live_instance":
			return "Test network on a live instance";
		case "instance_mode_changed":
			return `Stored mode is ${reason.stored}`;
	}
};

export default defineCommand({
	name: "status",
	summary: "Check local provider settings and required packages",
	context: ["billing-file"],
	examples: [
		"npx @senly/cli providers status",
		"npx @senly/cli providers status --json",
	],
	notes: [
		"Checks environment settings and installed packages. Run doctor to check connectivity and stored accounts.",
	],
	result: t.object({
		mode: t.string(),
		networks: t.array(
			t.object({
				provider: t.string(),
				network: t.string(),
				slug: t.string(),
				mode: t.string(),
				state: t.string(),
				issues: t.array(t.string()),
			}),
		),
	}),
	run: async ({ cwd, options, output, mode }) => {
		const config = await discoverConfig({ cwd, config: options.config });
		const report = requireProjectPackages(
			await inspectProviders({ baseURL: config.baseURL }),
			projectResolvesPackage(cwd),
		);
		const networks = report.providers.flatMap((provider) =>
			provider.networks.map((network) => ({
				provider: provider.name,
				network: network.name,
				slug: network.slug,
				mode: network.mode,
				state: network.state,
				issues: [...network.reasons, ...network.warnings].map(reasonLabel),
			})),
		);
		const active = networks.filter((n) => n.state === "active").length;
		const shown = networks.filter((n) => mode.debug || n.state !== "unset");
		output.rows([
			["Provider mode", report.mode],
			["Configured", `${active} of ${networks.length} networks`],
		]);
		if (shown.length === 0)
			output.info(
				"No payment network is configured. Use --debug to list the available networks.",
			);
		for (const n of shown) {
			const details = [stateLabels[n.state], ...n.issues].join(" · ");
			output.rows(
				[[`${n.provider} / ${n.slug}`, details]],
				n.state === "unset"
					? undefined
					: n.state === "active" && !n.issues.length
						? "ok"
						: "warn",
			);
		}
		if (mode.interactive)
			output.info(
				"Local settings only. Connectivity and stored accounts are checked by doctor.",
			);
		return {
			json: { mode: report.mode, networks },
			next: [
				nextStep(
					"Check the full setup",
					cli("doctor", ...projectFlags(options)),
				),
			],
		};
	},
});
