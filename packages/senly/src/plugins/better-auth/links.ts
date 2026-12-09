import * as z from "zod";

import { getCurrentAdapter } from "@/core/context";
import type { DBAdapter, Where } from "@/core/types/db/adapter";

import type { CustomerAuthLink } from "./types";

// SAFETY: `customerAuthLinks` is registered by this plugin's schema and is not in core `ModelMap`.
const MODEL = "customerAuthLinks" as Parameters<
	DBAdapter["findOne"]
>[0]["model"];

const customerAuthLinkSchema = z.object({
	id: z.string(),
	auth_provider: z.string(),
	auth_subject_id: z.string(),
	customer_id: z.string(),
	organization_id: z.string().nullable().default(null),
	created_at: z.union([z.date(), z.string()]).default(""),
});

const customerAuthLinkListSchema = z.array(customerAuthLinkSchema);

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

	return row ? customerAuthLinkSchema.parse(row) : null;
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

	return customerAuthLinkListSchema.parse(rows);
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
	// SAFETY: `customerAuthLinks` insert fields match this plugin's schema; core `ModelMap` does not include plugin tables.
	const data = {
		auth_provider: link.auth_provider,
		auth_subject_id: link.auth_subject_id,
		customer_id: link.customer_id,
		organization_id: link.organization_id ?? null,
	} as never;
	const row = await currentAdapter.create({
		model: MODEL,
		data,
	});

	return customerAuthLinkSchema.parse(row);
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
