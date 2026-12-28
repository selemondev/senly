import type { PublicLogger } from "@senly/logger";
import { createLogger } from "@senly/std-env";

import type { ProvidersReport, Reason } from "./types";

const terminal = createLogger({ level: "info" });

const reasonText = (reason: Reason): string => {
	switch (reason.kind) {
		case "missing_variable":
			return `missing_variable ${[reason.variable, ...(reason.alternatives ?? [])].join(" or ")}`;
		case "invalid_variable":
			return `invalid_variable ${reason.variable} (${reason.code}): ${reason.fix}`;
		case "missing_package":
			return `missing_package ${reason.package} (install with one of: ${reason.install.npm} | ${reason.install.pnpm} | ${reason.install.yarn} | ${reason.install.bun})`;
		case "package_load_failed":
			return `package_load_failed ${reason.package} (${reason.errorClass})`;
		case "test_network_on_live_instance":
			return "test_network_on_live_instance";
		case "instance_mode_changed":
			return `instance_mode_changed (stored mode ${reason.stored})`;
		case "receiving_account_changed":
			return "receiving_account_changed";
	}
};

export interface ProvidersStartupLine {
	level: "info" | "warn" | "error";
	message: string;
}

export const providersStartupLine = (
	report: ProvidersReport,
	run: { production: boolean; studio: boolean },
): ProvidersStartupLine => {
	if (!report.providers.length)
		return { level: "info", message: "No payment providers registered." };
	let anyActive = false;
	let simulation = false;
	let anyReason = false;
	let anyWarning = false;
	const anyConfigured = report.providers.some((provider) =>
		provider.networks.some((network) => network.state !== "unset"),
	);
	const parts = report.providers.flatMap((provider) => {
		if (provider.testClockOnly) {
			simulation = true;
			return [`${provider.name} (test clocks only)`];
		}
		if (
			anyConfigured &&
			provider.networks.every((network) => network.state === "unset")
		) {
			return [];
		}
		if (
			!anyConfigured &&
			provider.networks.length > 1 &&
			provider.networks.every((network) => network.state === "unset")
		) {
			return [`${provider.name} inactive (no variables set)`];
		}
		return provider.networks.flatMap((network) => {
			if (anyConfigured && network.state === "unset") return [];
			const label =
				provider.networks.length === 1
					? provider.name
					: `${provider.name} ${network.name}`;
			if (network.state === "active") {
				anyActive = true;
				const ports = `ports ${network.ports.join(", ")}`;
				if (network.warnings.length === 0)
					return [`${label} active (${ports})`];
				anyWarning = true;
				return [
					`${label} active (${ports}; warnings: ${network.warnings.map(reasonText).join(" | ")})`,
				];
			}
			if (network.state !== "unset") {
				anyReason ||= network.reasons.length > 0;
			}
			const state =
				network.state === "unset"
					? `${label} inactive (no variables set)`
					: `${label} inactive`;
			return [
				network.reasons.length === 0
					? state
					: `${state}: ${network.reasons.map(reasonText).join(" | ")}`,
			];
		});
	});
	if (report.x402.state === "configured") {
		parts.push(`x402 facilitator ${report.x402.origin}`);
	} else if (report.x402.state === "invalid") {
		anyReason = true;
		parts.push(
			`x402 unavailable: ${report.x402.reasons.map(reasonText).join(" | ")}`,
		);
	}
	const message = `Payment providers: ${parts.join("; ")}.`;
	if (run.studio && !run.production) return { level: "info", message };
	const level =
		(!anyActive && (!simulation || run.production || anyReason)) ||
		(run.production && anyReason)
			? "error"
			: anyReason || anyWarning
				? "warn"
				: "info";
	return { level, message };
};

export const logProvidersStartupLine = (
	logger: PublicLogger,
	report: ProvidersReport,
	run: { production: boolean; studio: boolean },
): void => {
	const line = providersStartupLine(report, run);
	const fields = {
		domain: "runtime",
		action: "providers.activation",
		outcome: line.level === "info" ? "success" : "degraded",
	} as const;
	if (line.level === "warn") {
		logger.logWarning(line.message, fields);
		return;
	}
	if (line.level === "error") logger.error(line.message, fields);
	else logger.info(line.message, fields);
	terminal[line.level](line.message);
};
