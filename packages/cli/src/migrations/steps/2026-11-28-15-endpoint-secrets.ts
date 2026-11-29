import { generateWebhookSecret, sealWebhookSecret } from "@senly/core/security";
import type { QueryFn } from "@senly/schema/engine";

import type { SqlDialect } from "../../commands/database";
import type { MigrationStep, StepWindow } from "../step";

const WEBHOOK_ENDPOINTS = "webhook_endpoints";
const ENDPOINT_SECRET_BATCH = 500;

const binder = (dialect: SqlDialect) => {
	const params: string[] = [];
	const bind = (value: string): string => {
		params.push(value);
		return dialect === "postgres" ? `$${params.length}` : "?";
	};
	return { bind, params };
};

const quote = (dialect: SqlDialect, name: string): string =>
	dialect === "postgres" ? `"${name}"` : `\`${name}\``;

const unsealedIds = async (
	query: QueryFn,
	dialect: SqlDialect,
	window: StepWindow,
): Promise<string[]> => {
	const q = (name: string) => quote(dialect, name);
	const { bind, params } = binder(dialect);
	const { rows } = await query(
		`select ${q("id")} from ${q(WEBHOOK_ENDPOINTS)} where ${q("id")} > ${bind(window.after)} and ${q("id")} <= ${bind(window.upTo)} and ${q("secret_sealed")} is null`,
		params,
	);
	return rows.map((row) => String(row.id));
};

const sealWindow = async (
	query: QueryFn,
	dialect: SqlDialect,
	instanceSecret: string,
	window: StepWindow,
): Promise<void> => {
	const ids = await unsealedIds(query, dialect, window);
	if (ids.length === 0) return;
	const q = (name: string) => quote(dialect, name);
	const { bind, params } = binder(dialect);
	const cases = ids
		.map(
			(id) =>
				`when ${bind(id)} then ${bind(sealWebhookSecret(generateWebhookSecret(), instanceSecret))}`,
		)
		.join(" ");
	const list = ids.map(bind).join(", ");
	await query(
		`update ${q(WEBHOOK_ENDPOINTS)} set ${q("secret_sealed")} = case ${q("id")} ${cases} end, ${q("previous_secret_sealed")} = null, ${q("previous_secret_expires_at")} = null where ${q("id")} in (${list}) and ${q("secret_sealed")} is null`,
		params,
	);
};

export const endpointSecrets: MigrationStep = {
	id: "2026-11-28-15-endpoint-secrets",
	position: "before_diff",
	tables: [WEBHOOK_ENDPOINTS],
	window: { table: WEBHOOK_ENDPOINTS, size: ENDPOINT_SECRET_BATCH },
	statements: () => [],
	keyedWrites: (dialect, window, instanceSecret) =>
		window === null
			? []
			: [
					{
						done: async (query) =>
							(await unsealedIds(query, dialect, window)).length === 0,
						run: (query) => sealWindow(query, dialect, instanceSecret, window),
					},
				],
	isApplied: async (query) => {
		const missing = await query(
			`select count(*) as total from ${WEBHOOK_ENDPOINTS} where secret_sealed is null`,
		);
		return Number(missing.rows[0]?.total ?? 0) === 0;
	},
};
