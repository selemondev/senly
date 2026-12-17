import { SenlyError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { Where } from "@/core/types/db/adapter";
import type { DbProviderNetworkHealth } from "@/core/types/db/schema/db";

export type ProviderNetworkHealthStatus = "healthy" | "unhealthy";

export interface ProviderNetworkHealthRecord {
	provider: string;
	network: string;
	status: ProviderNetworkHealthStatus;
	code: string | null;
	hold_settlement?: boolean;
	checked_at: Date;
	healthy_since: Date | null;
	outage_started_at: Date | null;
	updated_at: Date;
}

export interface RecordProviderNetworkHealthInput {
	provider: string;
	network: string;
	outcome: "passed" | "failed" | "inconclusive";
	code: string | null;
	holdSettlement?: boolean;
	checkedAt: Date;
}

export interface ProviderNetworkHealthTransition {
	record: ProviderNetworkHealthRecord | null;
	previousStatus: ProviderNetworkHealthStatus | null;
	previousOutageStartedAt: Date | null;
	transition: "became_healthy" | "became_unhealthy" | "recovered" | "unchanged";
	outageDurationMs: number;
}

export interface ProviderNetworkHealthMethods {
	findProviderNetworkHealth(
		provider: string,
		network: string,
	): Promise<ProviderNetworkHealthRecord | null>;
	listProviderNetworkHealth(): Promise<ProviderNetworkHealthRecord[]>;
	recordProviderNetworkHealth(
		input: RecordProviderNetworkHealthInput,
	): Promise<ProviderNetworkHealthTransition>;
}

const healthKeyWhere = (provider: string, network: string): Where[] => [
	{ field: "provider", value: provider },
	{ field: "network", value: network },
];

const toRecord = (
	row: DbProviderNetworkHealth,
): ProviderNetworkHealthRecord => ({
	provider: row.provider,
	network: row.network,
	status: row.status,
	code: row.code,
	hold_settlement: row.hold_settlement,
	checked_at: row.checked_at,
	healthy_since: row.healthy_since,
	outage_started_at: row.outage_started_at,
	updated_at: row.updated_at,
});

export const createProviderNetworkHealthMethods = (
	ctx: AdapterContext,
): ProviderNetworkHealthMethods => {
	const { adapter, create, findMany, findOne, update } = ctx;

	const lockRecord = async (provider: string, network: string) => {
		const [row] = await findMany(
			"provider_network_health",
			healthKeyWhere(provider, network),
			{ limit: 1, lock: "update" },
		);
		return row ? toRecord(row) : null;
	};

	const insertRow = async (
		values: Omit<ProviderNetworkHealthRecord, "updated_at"> & {
			updated_at: Date;
		},
	) => {
		try {
			const row = await runWithTransaction(
				adapter,
				() => create("provider_network_health", values),
				{ nested: "savepoint" },
			);
			return toRecord(row);
		} catch (error) {
			if (!isUniqueConstraintViolation(error)) throw error;
			return null;
		}
	};

	return {
		findProviderNetworkHealth: async (provider, network) => {
			const row = await findOne(
				"provider_network_health",
				healthKeyWhere(provider, network),
			);
			return row ? toRecord(row) : null;
		},

		listProviderNetworkHealth: async () => {
			const pageSize = 200;
			const rows: ProviderNetworkHealthRecord[] = [];
			for (let offset = 0; ; offset += pageSize) {
				const page = await findMany("provider_network_health", [], {
					limit: pageSize,
					offset,
					sortBy: { field: "network", direction: "asc" },
				});
				for (const row of page) rows.push(toRecord(row));
				if (page.length < pageSize) return rows;
			}
		},

		recordProviderNetworkHealth: async (input) =>
			runWithTransaction(
				adapter,
				async () => {
					const existing = await lockRecord(input.provider, input.network);

					if (input.outcome === "inconclusive") {
						if (!existing) {
							return {
								record: null,
								previousStatus: null,
								previousOutageStartedAt: null,
								transition: "unchanged",
								outageDurationMs: 0,
							};
						}
						const updated = await update(
							"provider_network_health",
							healthKeyWhere(input.provider, input.network),
							{
								checked_at: input.checkedAt,
								updated_at: input.checkedAt,
							},
						);
						return {
							record: updated ? toRecord(updated) : existing,
							previousStatus: existing.status,
							previousOutageStartedAt: existing.outage_started_at,
							transition: "unchanged",
							outageDurationMs: 0,
						};
					}

					const nextStatus: ProviderNetworkHealthStatus =
						input.outcome === "passed" ? "healthy" : "unhealthy";

					if (!existing) {
						const initialValues =
							nextStatus === "healthy"
								? {
										provider: input.provider,
										network: input.network,
										status: "healthy" as const,
										code: null,
										hold_settlement: false,
										checked_at: input.checkedAt,
										healthy_since: input.checkedAt,
										outage_started_at: null,
										updated_at: input.checkedAt,
									}
								: {
										provider: input.provider,
										network: input.network,
										status: "unhealthy" as const,
										code: input.code,
										hold_settlement: input.holdSettlement ?? false,
										checked_at: input.checkedAt,
										healthy_since: null,
										outage_started_at: input.checkedAt,
										updated_at: input.checkedAt,
									};
						const created = await insertRow(initialValues);
						if (created) {
							return {
								record: created,
								previousStatus: null,
								previousOutageStartedAt: null,
								transition:
									nextStatus === "healthy"
										? "became_healthy"
										: "became_unhealthy",
								outageDurationMs: 0,
							};
						}
					}

					const locked =
						existing ?? (await lockRecord(input.provider, input.network));
					if (!locked) {
						throw new SenlyError(
							`provider_network_health has no row for ${input.provider}/${input.network} after inserting it.`,
						);
					}

					if (nextStatus === "healthy") {
						const wasUnhealthy = locked.status === "unhealthy";
						const outageDurationMs =
							wasUnhealthy && locked.outage_started_at !== null
								? Math.max(
										0,
										input.checkedAt.getTime() -
											locked.outage_started_at.getTime(),
									)
								: 0;
						const updated = await update(
							"provider_network_health",
							healthKeyWhere(input.provider, input.network),
							{
								status: "healthy",
								code: null,
								hold_settlement: false,
								checked_at: input.checkedAt,
								healthy_since: wasUnhealthy
									? input.checkedAt
									: (locked.healthy_since ?? input.checkedAt),
								outage_started_at: null,
								updated_at: input.checkedAt,
							},
						);
						if (!updated) {
							throw new SenlyError(
								`provider_network_health row for ${input.provider}/${input.network} disappeared while locked.`,
							);
						}
						return {
							record: toRecord(updated),
							previousStatus: locked.status,
							previousOutageStartedAt: locked.outage_started_at,
							transition: wasUnhealthy ? "recovered" : "unchanged",
							outageDurationMs,
						};
					}

					const wasHealthy = locked.status === "healthy";
					const updated = await update(
						"provider_network_health",
						healthKeyWhere(input.provider, input.network),
						{
							status: "unhealthy",
							code: input.code,
							hold_settlement: input.holdSettlement ?? false,
							checked_at: input.checkedAt,
							healthy_since: null,
							outage_started_at: wasHealthy
								? input.checkedAt
								: (locked.outage_started_at ?? input.checkedAt),
							updated_at: input.checkedAt,
						},
					);
					if (!updated) {
						throw new SenlyError(
							`provider_network_health row for ${input.provider}/${input.network} disappeared while locked.`,
						);
					}
					return {
						record: toRecord(updated),
						previousStatus: locked.status,
						previousOutageStartedAt: locked.outage_started_at,
						transition: wasHealthy ? "became_unhealthy" : "unchanged",
						outageDurationMs: 0,
					};
				},
				{ requireTransaction: true },
			),
	};
};
