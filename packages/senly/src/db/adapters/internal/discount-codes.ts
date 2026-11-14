import { randomInt } from "node:crypto";

import type { AdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import type {
	DiscountCodeListResponse,
	DiscountCodeResponse,
} from "@/core/schemas";
import type { DbDiscountCode } from "@/core/types/db/schema/db";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const RANDOM_LENGTH = 10;

export type DiscountCodeLookup = {
	id: string;
	discount_id: string;
	customer_id: string | null;
	max_uses: number;
	times_used: number;
};

export interface DiscountCodeMethods {
	createDiscountCodes(input: {
		discount_id: string;
		count: number;
		max_uses: number;
		customer_id: string | null;
		prefix: string | null;
	}): Promise<DiscountCodeResponse[]>;
	listDiscountCodes(input: {
		discount_id: string;
		limit: number;
		starting_after?: string;
	}): Promise<DiscountCodeListResponse>;
	findDiscountCodeByCode(code: string): Promise<DiscountCodeLookup | null>;
}

const randomCode = (prefix: string | null): string => {
	let suffix = "";
	for (let index = 0; index < RANDOM_LENGTH; index += 1) {
		suffix += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
	}
	return `${prefix ? `${prefix.toUpperCase()}-` : ""}${suffix}`;
};

export const createDiscountCodeMethods = ({
	create,
	findOne,
	findMany,
	count,
	transaction,
}: Pick<AdapterOperations, "create" | "findOne" | "findMany" | "count"> & {
	transaction: <T>(fn: () => Promise<T>) => Promise<T>;
}): DiscountCodeMethods => {
	const toResponse = (
		row: DbDiscountCode,
		timesUsed: number,
	): DiscountCodeResponse => ({
		id: addPrefix("discount_codes", row.id),
		object: "discount_code",
		discount_id: addPrefix("discounts", row.discount_id),
		code: row.code,
		max_uses: row.max_uses,
		times_used: timesUsed,
		customer_id: row.customer_id
			? addPrefix("customers", row.customer_id)
			: null,
		created_at: toUnix(row.created_at) ?? 0,
	});

	const timesUsed = (codeId: string) =>
		count("discount_redemptions", [
			{ field: "discount_code_id", value: codeId },
		]);

	const codeTaken = async (normalized: string): Promise<boolean> =>
		(await findOne("discount_codes", [
			{ field: "normalized_code", value: normalized },
		])) !== null ||
		(await findOne("discounts", [
			{ field: "normalized_code", value: normalized },
			{ field: "deleted", value: false },
		])) !== null;

	return {
		createDiscountCodes: (input) =>
			transaction(async () => {
				const discountId = stripPrefix(input.discount_id);
				const customerId = input.customer_id
					? stripPrefix(input.customer_id)
					: null;
				const created: DiscountCodeResponse[] = [];
				const seen = new Set<string>();
				while (created.length < input.count) {
					const code = randomCode(input.prefix);
					const normalized = code.toUpperCase();
					if (seen.has(normalized) || (await codeTaken(normalized))) continue;
					seen.add(normalized);
					const row = await create("discount_codes", {
						discount_id: discountId,
						code,
						normalized_code: normalized,
						max_uses: input.max_uses,
						customer_id: customerId,
					});
					created.push(toResponse(row, 0));
				}
				return created;
			}),

		listDiscountCodes: async (input) => {
			const rows = await findMany(
				"discount_codes",
				[
					{ field: "discount_id", value: stripPrefix(input.discount_id) },
					...(input.starting_after
						? [
								{
									field: "id",
									value: stripPrefix(input.starting_after),
									operator: "lt" as const,
								},
							]
						: []),
				],
				{
					limit: input.limit + 1,
					sortBy: { field: "id", direction: "desc" },
				},
			);
			const page = rows.slice(0, input.limit);
			return {
				object: "list",
				data: await Promise.all(
					page.map(async (row) => toResponse(row, await timesUsed(row.id))),
				),
				has_more: rows.length > input.limit,
				url: `/v1/discounts/${input.discount_id}/codes`,
			};
		},

		findDiscountCodeByCode: async (code) => {
			const row = await findOne("discount_codes", [
				{ field: "normalized_code", value: code.trim().toUpperCase() },
			]);
			if (!row) return null;
			return {
				id: addPrefix("discount_codes", row.id),
				discount_id: addPrefix("discounts", row.discount_id),
				customer_id: row.customer_id
					? addPrefix("customers", row.customer_id)
					: null,
				max_uses: row.max_uses,
				times_used: await timesUsed(row.id),
			};
		},
	};
};
