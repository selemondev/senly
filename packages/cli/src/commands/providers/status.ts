import { inspectProviders, type ProvidersReport } from "@senly/core";

import { discoverConfig, providerSettings } from "../../core/config";
import { CliError, nextStep } from "../../core/errors";
import { cli, projectFlags } from "../../core/runner";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import {
	projectResolvesPackage,
	providerFailureMessage,
	registerProviderHint,
	requireProjectPackages,
} from "../doctor";

type Network = ProvidersReport["providers"][number]["networks"][number];
const callbackFields = {
	provider: t.string(),
	registration: t.string(),
	name: t.string(),
	method: t.enum(["GET", "POST"]),
};

const stateLabels = {
	simulated: "Test clocks only",
	active: "Configured",
	incomplete: "Missing settings",
	unset: "Not configured",
	invalid: "Invalid settings",
	mode_blocked: "Mode conflict",
	peer_missing: "Missing package",
	account_pending: "Review account",
} satisfies Record<Network["state"] | "simulated", string>;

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
		"Shows callback URLs and checks local settings and packages. Run doctor to check connectivity and stored accounts.",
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
		callbacks: t.array({
			anyOf: [
				t.object({ ...callbackFields, url: t.string() }),
				t.object({
					...callbackFields,
					automatic: t.enum([true], "No setup required"),
				}),
			],
		}),
	}),
	run: async ({ cwd, options, output, mode }) => {
		const config = await discoverConfig({ cwd, config: options.config });
		let inspected: ProvidersReport;
		try {
			inspected = await inspectProviders(providerSettings(config));
		} catch (error) {
			throw new CliError({
				reason: "invalid_config",
				message: providerFailureMessage(error instanceof Error ? error : null),
			});
		}
		const report = requireProjectPackages(
			inspected,
			projectResolvesPackage(cwd),
		);
		const networks = report.providers.flatMap((provider) =>
			provider.networks.map((network) => ({
				provider: provider.name,
				network: network.name,
				slug: network.slug,
				mode: network.mode,
				state: provider.testClockOnly ? ("simulated" as const) : network.state,
				issues: provider.testClockOnly
					? []
					: [...network.reasons, ...network.warnings].map(reasonLabel),
			})),
		);
		const callbacks = report.providers.flatMap((provider) =>
			(provider.callbacks ?? []).map(({ name, method, url, automatic }) => ({
				provider: provider.name,
				registration: provider.key,
				name,
				method,
				...(automatic ? { automatic } : { url }),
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
				report.providers.length === 0
					? registerProviderHint
					: "No payment network is configured. Use --debug to list the available networks.",
			);
		for (const n of shown) {
			const details = [stateLabels[n.state], ...n.issues].join(" · ");
			output.rows(
				[[`${n.provider} / ${n.slug}`, details]],
				n.state === "unset" || n.state === "simulated"
					? undefined
					: n.state === "active" && !n.issues.length
						? "ok"
						: "warn",
			);
		}
		if (callbacks.length) {
			output.info("Callbacks");
			output.rows(
				callbacks.map((callback) => [
					`${callback.registration} / ${callback.name} (${callback.method})`,
					"url" in callback ? callback.url : "Automatic (no setup required)",
				]),
			);
		}
		if (mode.interactive)
			output.info(
				"Local settings only. Connectivity and stored accounts are checked by doctor.",
			);
		return {
			json: { mode: report.mode, networks, callbacks },
			next: [
				nextStep(
					"Check the full setup",
					cli("doctor", ...projectFlags(options)),
				),
			],
		};
	},
});
