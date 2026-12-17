import { createProviderCalls } from "@/core/circuit-breaker/provider-call-policy";
import type {
	NetworkCheck,
	PaymentProviderAdapter,
} from "@/core/payments/contract";

import type { ProvidersReport } from "./types";

export interface NetworkCheckRow {
	provider: string;
	providerName: string;
	network: string;
	networkName: string;
	outcome: NetworkCheck["outcome"];
	code: string | null;
	warnings: readonly string[];
}

export interface NetworkCheckFold {
	outcome: NetworkCheck["outcome"];
	passed: readonly NetworkCheckRow[];
	failed: readonly NetworkCheckRow[];
	inconclusive: readonly NetworkCheckRow[];
}

export const foldNetworkChecks = (
	rows: readonly NetworkCheckRow[],
): NetworkCheckFold => {
	const passed = rows.filter((row) => row.outcome === "passed");
	const failed = rows.filter((row) => row.outcome === "failed");
	const inconclusive = rows.filter((row) => row.outcome === "inconclusive");
	return {
		outcome:
			failed.length > 0
				? "failed"
				: inconclusive.length > 0
					? "inconclusive"
					: "passed",
		passed,
		failed,
		inconclusive,
	};
};

export const runNetworkChecks = async (input: {
	report: ProvidersReport;
	adapterFor: (adapterId: string) => Promise<PaymentProviderAdapter | null>;
	timeoutMs: number;
	signal?: AbortSignal;
}): Promise<NetworkCheckRow[]> => {
	const rows: NetworkCheckRow[] = [];
	for (const provider of input.report.providers) {
		if (provider.status !== "active") continue;
		const adapter = await input.adapterFor(provider.adapterId);
		if (adapter === null) continue;
		const calls = createProviderCalls(adapter, {
			settings: { retries: 0, timeoutMs: { check: input.timeoutMs } },
		});
		try {
			for (const network of provider.networks) {
				if (network.state !== "active") continue;
				const result = await calls.check(
					{ network: network.id, doctor: true },
					input.signal,
				);
				rows.push({
					provider: provider.key,
					providerName: provider.name,
					network: network.id,
					networkName: network.name,
					outcome: result.ok
						? result.value.outcome
						: result.failure.kind === "defect"
							? "failed"
							: "inconclusive",
					code: result.ok ? result.value.code : result.failure.kind,
					warnings: result.ok
						? [
								...new Set(
									result.value.results.flatMap((check) =>
										check.status === "warn" && check.code !== null
											? [check.code]
											: [],
									),
								),
							]
						: [],
				});
			}
		} finally {
			calls.shutdown();
		}
	}
	return rows;
};
