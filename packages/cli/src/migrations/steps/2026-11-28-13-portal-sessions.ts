import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepStatement } from "../step";
import { tableExists } from "../tables";

const PORTAL_SESSIONS = "portal_sessions";
const KIND_TYPE = "portal_session_kind";
const SOURCES = [
	{ table: "customer_portal_sessions", kind: "billing" },
	{ table: "benefit_portal_sessions", kind: "benefits" },
] as const;
const COLUMNS = [
	"id",
	"customer_id",
	"expires_at",
	"revoked_at",
	"created_at",
	"updated_at",
];

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const unmoved = async (
	query: QueryFn,
	dialect: SqlDialect,
	table: string,
): Promise<number> => {
	const q = (name: string) => quote(dialect, name);
	return Number(
		(
			await query(
				`select count(*) as total from ${q(table)} s where not exists (select 1 from ${q(PORTAL_SESSIONS)} p where p.${q("id")} = s.${q("id")})`,
			)
		).rows[0]?.total ?? 0,
	);
};

const statementsFor = (dialect: SqlDialect): StepStatement[] => {
	const q = (name: string) => quote(dialect, name);
	const columns = COLUMNS.map(q).join(", ");
	const sourceColumns = COLUMNS.map((name) => `s.${q(name)}`).join(", ");
	return SOURCES.flatMap(({ table, kind }) => {
		const dropped = async (query: QueryFn) =>
			!(await tableExists(query, dialect, table));
		const kindValue =
			dialect === "postgres" ? `'${kind}'::${q(KIND_TYPE)}` : `'${kind}'`;
		return [
			{
				sql: `insert into ${q(PORTAL_SESSIONS)} (${q("kind")}, ${columns}) select ${kindValue}, ${sourceColumns} from ${q(table)} s where not exists (select 1 from ${q(PORTAL_SESSIONS)} p where p.${q("id")} = s.${q("id")})`,
				done: async (query) =>
					(await dropped(query)) ||
					(await unmoved(query, dialect, table)) === 0,
			},
			{ sql: `drop table ${q(table)}`, done: dropped },
		];
	});
};

export const portalSessions: MigrationStep = {
	id: "2026-11-28-13-portal-sessions",
	position: "after_diff",
	tables: [PORTAL_SESSIONS, "customers"],
	retires: SOURCES.map(({ table }) => table),
	statements: statementsFor,
	isApplied: async (query, dialect) => {
		for (const { table } of SOURCES) {
			if (await tableExists(query, dialect, table)) return false;
		}
		return true;
	},
};
