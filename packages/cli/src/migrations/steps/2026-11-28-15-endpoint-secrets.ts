import { generateWebhookSecret, sealWebhookSecret } from "@senly/core/security";
import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepWrite } from "../step";

const WEBHOOK_ENDPOINTS = "webhook_endpoints";
const ENDPOINT_SECRET_BATCH = 500;

const q = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const schemaOf = (dialect: SqlDialect): string =>
	dialect === "postgres" ? "current_schema()" : "database()";

const countOf = async (query: QueryFn, sql: string): Promise<number> =>
	Number((await query(sql)).rows[0]?.total ?? 0);

const unsealedCount = (query: QueryFn, dialect: SqlDialect) =>
	countOf(
		query,
		`select count(*) as total from ${q(dialect, WEBHOOK_ENDPOINTS)} where ${q(dialect, "secret_sealed")} is null`,
	);

const rootWindows = (query: QueryFn, dialect: SqlDialect) =>
	countOf(
		query,
		`select count(*) as total from ${q(dialect, WEBHOOK_ENDPOINTS)} where ${q(dialect, "previous_secret_sealed")} is null and ${q(dialect, "previous_secret_expires_at")} is not null`,
	);

const secretRequired = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<boolean> =>
	(await countOf(
		query,
		`select count(*) as total from information_schema.columns where table_schema = ${schemaOf(dialect)} and table_name = '${WEBHOOK_ENDPOINTS}' and column_name = 'secret_sealed' and is_nullable = 'NO'`,
	)) > 0;

const sealBatch = async (
	query: QueryFn,
	dialect: SqlDialect,
	instanceSecret: string,
): Promise<number> => {
	const { rows } = await query(
		`select ${q(dialect, "id")} as id from ${q(dialect, WEBHOOK_ENDPOINTS)} where ${q(dialect, "secret_sealed")} is null order by ${q(dialect, "id")} limit ${ENDPOINT_SECRET_BATCH}`,
	);
	if (rows.length === 0) return 0;
	const params: string[] = [];
	const bind = (value: string): string => {
		params.push(value);
		return dialect === "postgres" ? `$${params.length}` : "?";
	};
	const ids = rows.map((row) => String(row.id));
	const cases = ids
		.map(
			(id) =>
				`when ${bind(id)} then ${bind(sealWebhookSecret(generateWebhookSecret(), instanceSecret))}`,
		)
		.join(" ");
	const list = ids.map(bind).join(", ");
	await query(
		`update ${q(dialect, WEBHOOK_ENDPOINTS)} set ${q(dialect, "secret_sealed")} = case ${q(dialect, "id")} ${cases} end, ${q(dialect, "previous_secret_sealed")} = null, ${q(dialect, "previous_secret_expires_at")} = null where ${q(dialect, "id")} in (${list}) and ${q(dialect, "secret_sealed")} is null`,
		params,
	);
	return ids.length;
};

const requireSecretSql = async (
	query: QueryFn,
	dialect: SqlDialect,
): Promise<string> => {
	if (dialect === "postgres") {
		return `alter table "${WEBHOOK_ENDPOINTS}" alter column "secret_sealed" set not null`;
	}
	const [column] = (
		await query(
			`select column_type as type, character_set_name as charset, collation_name as collation from information_schema.columns where table_schema = database() and table_name = '${WEBHOOK_ENDPOINTS}' and column_name = 'secret_sealed'`,
		)
	).rows;
	const charset =
		column?.charset === null || column?.charset === undefined
			? ""
			: ` character set ${String(column.charset)} collate ${String(column.collation)}`;
	return `alter table \`${WEBHOOK_ENDPOINTS}\` modify column \`secret_sealed\` ${String(column?.type ?? "text")}${charset} not null`;
};

const writesFor = (
	dialect: SqlDialect,
	instanceSecret: string,
): StepWrite[] => [
	{
		done: async (query) => (await unsealedCount(query, dialect)) === 0,
		run: async (query) => {
			for (;;) {
				if ((await sealBatch(query, dialect, instanceSecret)) === 0) return;
			}
		},
	},
	{
		done: async (query) => (await rootWindows(query, dialect)) === 0,
		run: async (query) => {
			await query(
				`update ${q(dialect, WEBHOOK_ENDPOINTS)} set ${q(dialect, "previous_secret_expires_at")} = null where ${q(dialect, "previous_secret_sealed")} is null and ${q(dialect, "previous_secret_expires_at")} is not null`,
			);
		},
	},
	{
		done: (query) => secretRequired(query, dialect),
		run: async (query) => {
			await query(await requireSecretSql(query, dialect));
		},
	},
];

export const endpointSecrets: MigrationStep = {
	id: "2026-11-28-15-endpoint-secrets",
	position: "before_diff",
	tables: [WEBHOOK_ENDPOINTS],
	statements: () => [],
	keyedWrites: (dialect, _window, instanceSecret) =>
		writesFor(dialect, instanceSecret),
	isApplied: async (query, dialect) =>
		(await secretRequired(query, dialect)) &&
		(await rootWindows(query, dialect)) === 0,
};
