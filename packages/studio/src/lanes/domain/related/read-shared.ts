import type { DomainContext, DomainWhere } from "../read";
import { toEventListRows } from "../read";
import type { RELATED, RelatedKey, RelatedRow, RelatedSort } from "./contract";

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
