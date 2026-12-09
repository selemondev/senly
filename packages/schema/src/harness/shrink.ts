// Coarse reductions run first, since one coarse win removes many fine candidates; the result is 1-minimal, not global.
// Write sequences are a pure function of the schema, so shrinking the schema shrinks them too.
import type { SchemaSpec, TableSpec } from "@/harness/spec";
import { cloneSpec } from "@/harness/spec";

/** True when the candidate still exhibits the failure being minimised. */
export type FailurePredicate = (spec: SchemaSpec) => boolean;

export interface ShrinkResult {
	spec: SchemaSpec;
	/** Candidates evaluated. Useful for spotting a predicate that is too slow. */
	evaluated: number;
	/** Reductions that stuck, in order. */
	applied: string[];
}

const sizeOf = (spec: SchemaSpec): number =>
	spec.tables.reduce(
		(total, table) =>
			total +
			1 +
			table.columns.length +
			table.checks.length +
			table.indexes.length +
			table.uniques.length +
			table.foreignKeys.length,
		0,
	);

/** One reduction: a name and a transform that may return `undefined` to skip. */
interface Reduction {
	name: string;
	apply(spec: SchemaSpec): SchemaSpec | undefined;
}

const withoutTable = (
	spec: SchemaSpec,
	index: number,
): SchemaSpec | undefined => {
	const table = spec.tables[index];
	if (!table) return undefined;
	const next = cloneSpec(spec);
	next.tables.splice(index, 1);
	// Drop FKs pointing at it, or the result won't compile and the predicate answers a different question.
	for (const other of next.tables) {
		other.foreignKeys = other.foreignKeys.filter(
			(fk) => fk.targetTable !== table.key,
		);
	}
	return next;
};

const reductionsFor = (spec: SchemaSpec): Reduction[] => {
	const out: Reduction[] = [];

	if (spec.tables.length > 1) {
		out.push({
			name: "keep first half of tables",
			apply: (candidate) => {
				const keep = candidate.tables.slice(
					0,
					Math.ceil(candidate.tables.length / 2),
				);
				const keys = new Set(keep.map((table) => table.key));
				return {
					tables: keep.map((table) => ({
						...table,
						foreignKeys: table.foreignKeys.filter((fk) =>
							keys.has(fk.targetTable),
						),
					})),
				};
			},
		});
		out.push({
			name: "keep second half of tables",
			apply: (candidate) => {
				const keep = candidate.tables.slice(
					Math.ceil(candidate.tables.length / 2),
				);
				const keys = new Set(keep.map((table) => table.key));
				return {
					tables: keep.map((table) => ({
						...table,
						foreignKeys: table.foreignKeys.filter((fk) =>
							keys.has(fk.targetTable),
						),
					})),
				};
			},
		});
	}
	for (let index = spec.tables.length - 1; index >= 0; index -= 1) {
		out.push({
			name: `drop table ${spec.tables[index]?.name}`,
			apply: (candidate) => withoutTable(candidate, index),
		});
	}

	const perTable = (
		label: string,
		mutate: (table: TableSpec) => TableSpec | undefined,
	): void => {
		for (let index = 0; index < spec.tables.length; index += 1) {
			out.push({
				name: `${label} on ${spec.tables[index]?.name}`,
				apply: (candidate) => {
					const table = candidate.tables[index];
					if (!table) return undefined;
					const replacement = mutate(structuredClone(table));
					if (!replacement) return undefined;
					const next = cloneSpec(candidate);
					next.tables[index] = replacement;
					return next;
				},
			});
		}
	};

	// Constraints before columns: dropping a constraint frees the columns it reads.
	perTable("drop all checks", (table) =>
		table.checks.length ? { ...table, checks: [] } : undefined,
	);
	perTable("drop all indexes", (table) =>
		table.indexes.length ? { ...table, indexes: [] } : undefined,
	);
	perTable("drop all uniques", (table) =>
		table.uniques.length ? { ...table, uniques: [] } : undefined,
	);
	perTable("drop all foreign keys", (table) =>
		table.foreignKeys.length ? { ...table, foreignKeys: [] } : undefined,
	);
	perTable("drop guard", (table) => {
		if (!table.guard) return undefined;
		const { guard: _guard, ...rest } = table;
		return rest;
	});

	const dropFromCollection = (
		table: TableSpec,
		collection: "checks" | "indexes" | "uniques" | "foreignKeys",
		position: number,
	): void => {
		switch (collection) {
			case "checks":
				table.checks.splice(position, 1);
				return;
			case "indexes":
				table.indexes.splice(position, 1);
				return;
			case "uniques":
				table.uniques.splice(position, 1);
				return;
			case "foreignKeys":
				table.foreignKeys.splice(position, 1);
				return;
		}
	};

	for (const [collection, label] of [
		["checks", "check"],
		["indexes", "index"],
		["uniques", "unique"],
		["foreignKeys", "foreign key"],
	] as const) {
		for (let index = 0; index < spec.tables.length; index += 1) {
			const table = spec.tables[index];
			if (!table) continue;
			for (
				let position = table[collection].length - 1;
				position >= 0;
				position -= 1
			) {
				out.push({
					name: `drop ${label} ${position} on ${table.name}`,
					apply: (candidate) => {
						const current = candidate.tables[index];
						if (!current?.[collection][position]) return undefined;
						const next = cloneSpec(candidate);
						const replacement = next.tables[index];
						if (!replacement) return undefined;
						dropFromCollection(replacement, collection, position);
						return next;
					},
				});
			}
		}
	}

	// Never drop the id column, so a shrunk case still has a key a write sequence can target.
	for (let index = 0; index < spec.tables.length; index += 1) {
		const table = spec.tables[index];
		if (!table) continue;
		for (
			let position = table.columns.length - 1;
			position >= 1;
			position -= 1
		) {
			const column = table.columns[position];
			if (!column) continue;
			out.push({
				name: `drop column ${column.name} on ${table.name}`,
				apply: (candidate) => {
					const current = candidate.tables[index];
					const removed = current?.columns[position];
					if (!current || !removed) return undefined;
					const used =
						current.checks.some((check) =>
							JSON.stringify(check).includes(`"${removed.property}"`),
						) ||
						current.indexes.some((entry) =>
							entry.columns.includes(removed.property),
						) ||
						current.uniques.some((entry) =>
							entry.columns.includes(removed.property),
						) ||
						current.foreignKeys.some((fk) =>
							fk.columns.includes(removed.property),
						) ||
						(current.guard?.kind === "freezeWhen" &&
							current.guard.column === removed.property) ||
						candidate.tables.some((other) =>
							other.foreignKeys.some(
								(fk) =>
									fk.targetTable === current.key &&
									fk.targetColumns.includes(removed.property),
							),
						);
					if (used) return undefined;
					const next = cloneSpec(candidate);
					next.tables[index]?.columns.splice(position, 1);
					return next;
				},
			});
		}
	}

	for (let index = 0; index < spec.tables.length; index += 1) {
		for (
			let position = 0;
			position < (spec.tables[index]?.columns.length ?? 0);
			position += 1
		) {
			out.push({
				name: `shorten string length on ${spec.tables[index]?.columns[position]?.name}`,
				apply: (candidate) => {
					const column = candidate.tables[index]?.columns[position];
					if (column?.type !== "string" || (column.length ?? 0) <= 8) {
						return undefined;
					}
					const next = cloneSpec(candidate);
					const target = next.tables[index]?.columns[position];
					if (target)
						target.length = Math.max(8, Math.floor((target.length ?? 8) / 2));
					return next;
				},
			});
		}
	}

	return out;
};

export const shrink = (
	spec: SchemaSpec,
	fails: FailurePredicate,
	options: { maxPasses?: number; maxCandidates?: number } = {},
): ShrinkResult => {
	const maxPasses = options.maxPasses ?? 12;
	const maxCandidates = options.maxCandidates ?? 4000;
	let current = cloneSpec(spec);
	const applied: string[] = [];
	let evaluated = 0;

	if (!fails(current)) {
		return {
			spec: current,
			evaluated: 1,
			applied: ["<predicate did not fail on the input>"],
		};
	}

	for (let pass = 0; pass < maxPasses; pass += 1) {
		const before = sizeOf(current);
		for (const reduction of reductionsFor(current)) {
			if (evaluated >= maxCandidates) break;
			const candidate = reduction.apply(current);
			if (!candidate || candidate.tables.length === 0) continue;
			evaluated += 1;
			let stillFails = false;
			try {
				stillFails = fails(candidate);
			} catch {
				// A candidate that cannot even be evaluated is not a smaller witness.
				stillFails = false;
			}
			if (stillFails) {
				current = candidate;
				applied.push(reduction.name);
			}
		}
		if (sizeOf(current) === before) break;
	}

	return { spec: current, evaluated, applied };
};
