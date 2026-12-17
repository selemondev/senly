import type { CustomerStateLimit } from "@senly/shared";

export type LimitGrant = {
	key: string;
	limit: number;
	benefit_id: string;
	subscription_id: string | null;
};

export type LimitOverride = {
	key: string;
	limit: number;
	subscription_id: string;
	override_id: string;
};

export const mergeLimits = (
	grants: readonly LimitGrant[],
	overrides: readonly LimitOverride[],
	counts: ReadonlyMap<string, number>,
): CustomerStateLimit[] => {
	const overridden = new Set(
		overrides.map((entry) => `${entry.subscription_id}\u0000${entry.key}`),
	);
	const merged = new Map<string, CustomerStateLimit>();
	const offer = (
		candidate: Pick<CustomerStateLimit, "key" | "limit" | "source">,
	) => {
		const current = merged.get(candidate.key);
		if (!current || candidate.limit > current.limit) {
			const used = counts.get(candidate.key) ?? 0;
			merged.set(candidate.key, {
				...candidate,
				used,
				remaining: candidate.limit - used,
			});
		}
	};

	for (const entry of overrides) {
		offer({
			key: entry.key,
			limit: entry.limit,
			source: {
				kind: "override",
				subscription_id: entry.subscription_id,
				override_id: entry.override_id,
			},
		});
	}
	for (const entry of grants) {
		if (
			entry.subscription_id &&
			overridden.has(`${entry.subscription_id}\u0000${entry.key}`)
		) {
			continue;
		}
		offer({
			key: entry.key,
			limit: entry.limit,
			source: { kind: "benefit", benefit_id: entry.benefit_id },
		});
	}

	return [...merged.values()].sort((a, b) =>
		a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
	);
};
