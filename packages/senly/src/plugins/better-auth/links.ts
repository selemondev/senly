import { getCurrentAdapter } from "@/core/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";

import type { CustomerAuthLink } from "./types";

// The bridge table is plugin-owned, so it is not part of the core ModelMap
// the adapter generics are keyed by. The casts below confine that gap to
// this module; every caller works with the typed CustomerAuthLink row.
const MODEL = "customerAuthLinks" as Parameters<
	DBAdapter["findOne"]
>[0]["model"];

const bySubject = (provider: string, subjectId: string): Where[] => [
	{ field: "auth_provider", value: provider },
	{ field: "auth_subject_id", value: subjectId },
];

export const findLinkBySubject = async (
	adapter: DBAdapter,
	provider: string,
	subjectId: string,
): Promise<CustomerAuthLink | null> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const row = await currentAdapter.findOne({
		model: MODEL,
		where: bySubject(provider, subjectId),
	});

	return (row as CustomerAuthLink | null) ?? null;
};

export const findLinksByCustomer = async (
	adapter: DBAdapter,
	provider: string,
	customerId: string,
): Promise<CustomerAuthLink[]> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const rows = await currentAdapter.findMany({
		model: MODEL,
		where: [
			{ field: "auth_provider", value: provider },
			{ field: "customer_id", value: customerId },
		],
	});

	return rows as unknown as CustomerAuthLink[];
};

export const createLink = async (
	adapter: DBAdapter,
	link: {
		auth_provider: string;
		auth_subject_id: string;
		customer_id: string;
		organization_id?: string | null;
	},
): Promise<CustomerAuthLink> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	const row = await currentAdapter.create({
		model: MODEL,
		data: {
			auth_provider: link.auth_provider,
			auth_subject_id: link.auth_subject_id,
			customer_id: link.customer_id,
			organization_id: link.organization_id ?? null,
		} as never,
	});

	return row as unknown as CustomerAuthLink;
};

export const deleteLinksBySubject = async (
	adapter: DBAdapter,
	provider: string,
	subjectId: string,
): Promise<number> => {
	const currentAdapter = await getCurrentAdapter(adapter);
	return currentAdapter.deleteMany({
		model: MODEL,
		where: bySubject(provider, subjectId),
	});
};
