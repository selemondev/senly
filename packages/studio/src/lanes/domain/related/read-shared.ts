import * as z from "zod";

import type { DomainContext, DomainWhere } from "../read";
import { toEventListRows } from "../read";
import type { RELATED, RelatedKey, RelatedRow, RelatedSort } from "./contract";

const unconfirmedPhoneSchema = z.object({
	_senly_phone_number: z.string().min(1),
});

export type RawRow = { id: string } & Record<string, unknown>;

type FilterName<K extends RelatedKey> = keyof (typeof RELATED)[K]["filters"] &
	string;

export type RelationDef<K extends RelatedKey> = {
	model: string;
	scope: (
		ctx: DomainContext,
		parentId: string,
	) => Promise<DomainWhere[] | null>;
	columns: Readonly<Record<RelatedSort<K>, string>>;
	search: readonly string[];
	searchExtra?: (
		ctx: DomainContext,
		term: string,
		scope: DomainWhere[],
	) => Promise<DomainWhere[]>;
	idSearch?: false;
	filters: Readonly<
		Record<FilterName<K>, string | ((value: string) => DomainWhere[])>
	>;
	rows: (
		ctx: DomainContext,
		raw: RawRow[],
		now: Date,
	) => Promise<RelatedRow<K>[]>;
};

export const ownedBy =
	(column: string) =>
	(_ctx: DomainContext, parentId: string): Promise<DomainWhere[]> =>
		Promise.resolve([{ field: column, value: parentId }]);

export const hydrate = async <T>(
	raw: ReadonlyArray<{ id: string }>,
	prefix: string,
	find: (id: string) => Promise<T | null>,
): Promise<T[]> => {
	const lookups: Array<Promise<T | null>> = raw.map((row) =>
		find(`${prefix}${row.id}`),
	);
	const found: Array<T | null> = await Promise.all(lookups);
	return found.filter((row): row is T => row !== null);
};

type EventsKey = Exclude<
	Extract<RelatedKey, `${string}.events`>,
	"meters.events"
>;

export const paymentIntentAttemptSearch = async (
	ctx: DomainContext,
	term: string,
	scope: DomainWhere[],
): Promise<DomainWhere[]> => {
	const escaped = term.replace(/[\\%_]/g, "\\$&");
	const variants = [
		...new Set([
			escaped,
			escaped.toLowerCase(),
			escaped.toUpperCase(),
			escaped.charAt(0).toUpperCase() + escaped.slice(1).toLowerCase(),
		]),
	];
	const where: DomainWhere[] = [];
	for (const field of ["payer_identifier", "provider_reference"]) {
		for (const value of variants) {
			where.push({
				field,
				value,
				operator: "contains",
				connector: "OR",
			});
		}
	}
	const [attempts, unconfirmed] = await Promise.all([
		ctx.adapter.findMany({
			model: "payment_attempts",
			where,
			limit: 500,
		}),
		ctx.adapter.findMany({
			model: "payment_intents",
			where: [...scope, { field: "latest_attempt_id", value: null }],
			limit: 500,
		}),
	]);
	const needle = term.toLowerCase();
	const matchedUnconfirmedIds = unconfirmed.flatMap((row) => {
		if (row.id === undefined) return [];
		const parsed = unconfirmedPhoneSchema.safeParse(row.metadata);
		if (!parsed.success) return [];
		return parsed.data._senly_phone_number.toLowerCase().includes(needle)
			? [row.id]
			: [];
	});
	const ids = [
		...new Set([
			...attempts.flatMap((row) =>
				row.payment_intent_id === undefined ? [] : [row.payment_intent_id],
			),
			...matchedUnconfirmedIds,
		]),
	];
	if (ids.length === 0) return [];
	return [
		{
			field: "id",
			value: ids,
			operator: "in",
			connector: "OR",
		},
	];
};

export const eventsOf = (objectType: string): RelationDef<EventsKey> => ({
	model: "events",
	scope: (_ctx, parentId) =>
		Promise.resolve([
			{ field: "object_type", value: objectType },
			{ field: "object_id", value: parentId },
		]),
	columns: { created: "created_at", type: "type" },
	search: ["type"],
	filters: {},
	rows: async (ctx, raw) =>
		toEventListRows(
			ctx,
			await hydrate(raw, "evt_", (id) => ctx.internalAdapter.findEventById(id)),
		),
});
