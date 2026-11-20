import type { ProvidersReport, Reason } from "./types";

const reasonText = (reason: Reason): string => {
	switch (reason.kind) {
		case "missing_variable":
			return `missing_variable ${reason.variable}`;
		case "invalid_variable":
			return `invalid_variable ${reason.variable} (${reason.code})`;
		case "missing_package":
			return `missing_package ${reason.package} (install with one of: ${reason.install.npm} | ${reason.install.pnpm} | ${reason.install.yarn} | ${reason.install.bun})`;
		case "package_load_failed":
			return `package_load_failed ${reason.package}: ${reason.message}`;
		case "test_network_on_live_instance":
			return "test_network_on_live_instance";
		case "instance_mode_changed":
			return `instance_mode_changed (stored mode ${reason.stored})`;
		case "receiving_account_changed":
			return "receiving_account_changed";
	}
};

export const providersStartupLine = (
	report: ProvidersReport,
	production: boolean,
): { level: "info" | "warn" | "error"; message: string } => {
	let anyActive = false;
	let anyReason = false;
	let anyWarning = false;
	const parts = report.providers.flatMap((provider) =>
		provider.networks.map((network) => {
			const label =
				provider.networks.length === 1
					? provider.name
					: `${provider.name} ${network.name}`;
			if (network.state === "active") {
				anyActive = true;
				const ports = `ports ${network.ports.join(", ")}`;
				if (network.warnings.length === 0) return `${label} active (${ports})`;
				anyWarning = true;
				return `${label} active (${ports}; ${network.warnings.map(reasonText).join(", ")})`;
			}
			if (network.reasons.length === 0) {
				return `${label} inactive (no variables set)`;
			}
			anyReason = true;
			return `${label} inactive: ${network.reasons.map(reasonText).join(", ")}`;
		}),
	);
	const level =
		!anyActive || (production && anyReason)
			? "error"
			: anyReason || anyWarning
				? "warn"
				: "info";
	return { level, message: `Payment providers: ${parts.join("; ")}.` };
};
