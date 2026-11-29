import { SenlyError } from "@senly/errors";
import type { Dialect } from "@senly/schema/engine";
import * as z from "zod";

export type SqlValue = string | number | boolean | null;

export type SqlCell = string | number | bigint | boolean | Date | null;

export type SqlRow = Record<string, SqlCell>;

const sqlRowsSchema = z.array(
	z.record(
		z.string(),
		z.union([
			z.string(),
			z.number(),
			z.bigint(),
			z.boolean(),
			z.date(),
			z.null(),
		]),
	),
);

export const sqlReadResultSchema = z.union([
	z.object({ rows: sqlRowsSchema }),
	z.tuple([sqlRowsSchema], z.unknown()),
]);

const READ_STATEMENT_START = /^\s*(SELECT|WITH)\b/i;
const WRITE_STATEMENT_TOKEN = /\b(INSERT|UPDATE|DELETE|MERGE|INTO|LOCK)\b|;/i;

export const assertReadOnlyQuery = (query: SqlQuery): SqlQuery => {
	const text = query.strings.join(" ");
	if (!READ_STATEMENT_START.test(text) || WRITE_STATEMENT_TOKEN.test(text)) {
		throw new SenlyError(
			"selectRows runs one read-only SELECT or WITH statement and nothing else",
		);
	}
	return query;
};

export class SqlQuery {
	constructor(
		readonly strings: readonly string[],
		readonly values: readonly SqlValue[],
	) {}
}

export type SqlQueryBuilder = (dialect: Dialect) => SqlQuery;

export const sqlQuery = (
	strings: TemplateStringsArray,
	...parts: Array<SqlValue | SqlQuery>
): SqlQuery => {
	const text: string[] = [strings[0] ?? ""];
	const values: SqlValue[] = [];
	const append = (fragment: string) => {
		text[text.length - 1] += fragment;
	};
	parts.forEach((part, index) => {
		if (part instanceof SqlQuery) {
			append(part.strings[0] ?? "");
			part.values.forEach((value, valueIndex) => {
				values.push(value);
				text.push(part.strings[valueIndex + 1] ?? "");
			});
		} else {
			values.push(part);
			text.push("");
		}
		append(strings[index + 1] ?? "");
	});
	return new SqlQuery(text, values);
};

export const rawSql = (text: string): SqlQuery => new SqlQuery([text], []);

export const joinSql = (
	parts: readonly SqlQuery[],
	separator: string,
): SqlQuery =>
	parts.reduce<SqlQuery>(
		(joined, part, index) =>
			index === 0 ? part : sqlQuery`${joined}${rawSql(separator)}${part}`,
		rawSql(""),
	);
