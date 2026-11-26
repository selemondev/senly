import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { EventsEnum } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { stripPrefix } from "@/core/db/utils";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { INVOICE_PAID_DATA } from "@/test-support/event-data";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";

type Target = "postgres:16" | "mysql:8.0" | "mysql:8.4" | "mysql:9.7";

const TARGETS: readonly Target[] = [
	"postgres:16",
	"mysql:8.0",
	"mysql:8.4",
	"mysql:9.7",
];

const skipReason = pgUnavailableReason() ?? mysqlUnavailableReason();

type Backend = {
	internal: InternalAdapter;
	teardown: () => Promise<void>;
	readLastSequence: (
		objectType: string,
		objectId: string,
	) => Promise<number | null>;
};

const setupBackend = async (target: Target): Promise<Backend> => {
	if (target === "postgres:16") {
		const pg: TestDatabase = await createTestDatabase();
		return {
			internal: pg.internalAdapter,
			teardown: () => pg.teardown(),
			readLastSequence: async (objectType, objectId) => {
				const { rows } = await pg.pool.query<{ last_sequence: number }>(
					"select last_sequence from event_object_sequences where object_type = $1 and object_id = $2",
					[objectType, objectId],
				);
				return rows[0]?.last_sequence ?? null;
			},
		};
	}

	const mysql: MySQLHarness = await createMySQLHarness(target);
	const ddl = generateSQL({ dialect: "mysql", schema: senlySchema }).sql;
	const triggers = generateTriggers({
		dialect: "mysql",
		schema: senlySchema,
	}).sql;
	await mysql.apply(ddl);
	await mysql.apply(triggers);
	const runtime = await createMySqlRuntime(partialFake<MySqlPool>(mysql.pool), {
		portableSchema: senlySchema,
	});
	// SAFETY: drizzleAdapter returns a DBAdapter<SenlyOptions> for MySQL runtimes.
	const adapter = drizzleAdapter(runtime)(
		partialFake<SenlyOptions>({ version: DEFAULT_VERSION }),
	) as DBAdapter<SenlyOptions>;
	const internal = createInternalAdapter(adapter, {
		apiVersion: DEFAULT_VERSION,
	});
	return {
		internal,
		teardown: () => mysql.teardown(),
		readLastSequence: async (objectType, objectId) => {
			const [rows] = await mysql.pool.query(
				"select last_sequence from event_object_sequences where object_type = ? and object_id = ?",
				[objectType, objectId],
			);
			// SAFETY: SELECT returns an array of rows with numeric last_sequence.
			const list = rows as Array<{ last_sequence: number }>;
			return list[0]?.last_sequence ?? null;
		},
	};
};

describe.skipIf(skipReason !== null)(
	"per-object event sequence allocation under concurrency (Postgres 16 + MySQL 8.0 / 8.4 / 9.7)",
	() => {
		const backends = new Map<Target, Backend>();

		beforeAll(async () => {
			for (const target of TARGETS) {
				backends.set(target, await setupBackend(target));
			}
		}, 240_000);

		afterAll(async () => {
			await Promise.all(
				TARGETS.map((target) =>
					backends
						.get(target)
						?.teardown()
						.catch(() => {}),
				),
			);
		}, 60_000);

		it.each(TARGETS)(
			"%s: concurrent createEvent writers for one object produce strictly consecutive 1..N with zero duplicates",
			async (target) => {
				const backend = backends.get(target);
				if (!backend) throw new Error(`Missing backend for ${target}`);
				const objectId = `in_${uuidv7()}`;
				const otherObjectId = `in_${uuidv7()}`;
				const total = 12;

				const [primaryEvents, otherEvents] = await Promise.all([
					Promise.all(
						Array.from({ length: total }, (_, index) =>
							backend.internal.createEvent({
								type: EventsEnum.INVOICE_PAID,
								object_type: "invoice",
								object_id: objectId,
								data: INVOICE_PAID_DATA,
								api_version: DEFAULT_VERSION,
								idempotency_key: `seq-${target}-primary-${index}-${uuidv7()}`,
							}),
						),
					),
					Promise.all(
						Array.from({ length: 3 }, (_, index) =>
							backend.internal.createEvent({
								type: EventsEnum.INVOICE_PAID,
								object_type: "invoice",
								object_id: otherObjectId,
								data: INVOICE_PAID_DATA,
								api_version: DEFAULT_VERSION,
								idempotency_key: `seq-${target}-other-${index}-${uuidv7()}`,
							}),
						),
					),
				]);

				const primarySequences = primaryEvents
					.map((event) => event.sequence)
					.sort((a, b) => (a ?? 0) - (b ?? 0));
				expect(primarySequences).toEqual(
					Array.from({ length: total }, (_, index) => index + 1),
				);
				expect(
					primaryEvents.every((event) => event.api_version === DEFAULT_VERSION),
				).toBe(true);

				const otherSequences = otherEvents
					.map((event) => event.sequence)
					.sort((a, b) => (a ?? 0) - (b ?? 0));
				expect(otherSequences).toEqual([1, 2, 3]);

				const persisted = await backend.readLastSequence(
					"invoice",
					stripPrefix(objectId),
				);
				expect(persisted).toBe(total);
			},
			60_000,
		);
	},
);
