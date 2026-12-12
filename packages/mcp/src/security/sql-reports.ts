import { z } from "zod";

export const reportRow = z
	.strictObject({
		day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
		currency: z.string().regex(/^[A-Z]{3}$/),
		status: z.string().regex(/^[A-Z0-9_]{1,64}$/),
		records: z.union([
			z.string().regex(/^\d+$/),
			z.number().int().nonnegative(),
			z
				.bigint()
				.nonnegative()
				.transform((value) => value.toString()),
		]),
	})
	.partial();

// Only render the small report grammar. Never forward user SQL, even when
// routing to a host-supplied executor.
const columns = ["day", "currency", "status", "records"];
const projection =
	/^select\s+([a-z_*,\s]+?)\s+from\s+senly_mcp\.(payment_counts|invoice_counts)\b/i;
const filter =
	/^\s+(where|and)\s+(day|currency|status)\s*(=|>=|<=)\s*'([a-z0-9_-]{1,64})'/i;
const ordering =
	/^\s+order\s+by\s+(day|currency|status|records)\b(?:\s+(asc|desc)\b)?/i;
const limit = /^\s+limit\s+([0-9]{1,6})$/i;

export const compileReport = (raw: string, maxRows?: number): string | null => {
	if (raw.length > 2048) return null;
	const sql = raw.trim().replace(/;$/, "").trimEnd();
	const head = projection.exec(sql);
	if (!head) return null;
	const selected =
		head[1] === "*"
			? columns
			: head[1]!
					.toLowerCase()
					.split(",")
					.map((name) => name.trim());
	if (
		new Set(selected).size !== selected.length ||
		selected.some((name) => !columns.includes(name))
	)
		return null;
	let result =
		"SELECT " +
		selected.join(", ") +
		" FROM senly_mcp." +
		head[2]!.toLowerCase();
	let rest = sql.slice(head[0].length);
	for (let index = 0; index < 4; index++) {
		const match = filter.exec(rest);
		if (!match) break;
		const keyword = index === 0 ? "WHERE" : "AND";
		if (match[1]!.toUpperCase() !== keyword) return null;
		const column = match[2]!.toLowerCase();
		if (column !== "day" && match[3] !== "=") return null;
		result +=
			" " + keyword + " " + column + " " + match[3] + " '" + match[4] + "'";
		rest = rest.slice(match[0].length);
	}
	const order = ordering.exec(rest);
	if (order) {
		result +=
			" ORDER BY " +
			order[1]!.toLowerCase() +
			" " +
			(order[2] ?? "ASC").toUpperCase();
		rest = rest.slice(order[0].length);
	}
	const requested = limit.exec(rest);
	if (rest && !requested) return null;
	const cap = requested
		? Math.min(Number(requested[1]), maxRows ?? Infinity)
		: maxRows;
	return cap === undefined ? result : result + " LIMIT " + cap;
};

// Run under pg_catalog search_path on the same connection as the report.
// has_any_column_privilege also catches a role granted just one base column.
export const checkReportRole = `
SELECT current_user = session_user
 AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
 AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
 AND NOT has_database_privilege(current_database(), 'CREATE')
 AND NOT EXISTS (SELECT FROM pg_namespace WHERE has_schema_privilege(oid,'CREATE'))
 AND NOT EXISTS (
   SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname NOT IN ('pg_catalog','information_schema')
     AND c.relkind IN ('r','p','v','m','f')
     AND (has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
       OR has_any_column_privilege(c.oid,'INSERT,UPDATE,REFERENCES')
       OR (has_any_column_privilege(c.oid,'SELECT') AND NOT (
          n.nspname='senly_mcp' AND c.relname IN ('payment_counts','invoice_counts')
          AND c.relkind='v' AND 'security_barrier=true'=ANY(coalesce(c.reloptions, ARRAY[]::text[]))
       )))
 ) AS scoped
FROM pg_roles r WHERE r.rolname=current_user`;
