import { column, defineTable } from "@senly/schema";
import { buildSchema, generateSQL } from "@senly/schema/engine";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as z from "zod";

import { createSenlyEndpoint } from "@/core/init";
import { defineSenlyPlugin } from "@/core/plugins";
import { pluginSchemasToSchemaPlugins } from "@/core/plugins/schema-bridge";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { TestDatabase } from "@/test-support/pg-harness";
import { createTestDatabase } from "@/test-support/pg-harness";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

// SAFETY: ModelName lists core tables only; plugin_notes is registered by the plugin below.
const MODEL = "pluginNotes" as Parameters<DBAdapter["findOne"]>[0]["model"];

const notes = defineSenlyPlugin({
	id: "notes",
	schema: {
		tables: {
			pluginNotes: defineTable("plugin_notes", {
				id: column.uuid("id").runtimeDefaultUuidV7().primaryKey(),
				topic: column.string("topic", { length: 32 }).notNull(),
				text: column.text("text").notNull(),
			}),
		},
	},
	endpoints: (ctx) => ({
		add: createSenlyEndpoint(
			"/notes",
			{
				method: "POST",
				body: z.object({ topic: z.string(), text: z.string() }),
			},
			async ({ body }) => {
				// SAFETY: body matches the plugin_notes columns; ModelMap has no entry for plugin tables.
				await ctx.adapter.create({ model: MODEL, data: body as never });
				return { saved: true };
			},
		),
		list: createSenlyEndpoint(
			"/notes",
			{ method: "GET", query: z.object({ topic: z.string() }) },
			async ({ query }) => {
				const rows = await ctx.adapter.findMany({
					model: MODEL,
					where: [{ field: "topic", value: query.topic }],
				});
				const texts = z
					.array(z.object({ text: z.string() }))
					.parse(rows)
					.map((row) => row.text);
				return { texts };
			},
		),
	}),
});

type NotesSdk = {
	notes: {
		add: (body: { topic: string; text: string }) => Promise<{ saved: boolean }>;
		list: (query: { topic: string }) => Promise<{ texts: string[] }>;
	};
};

describe.skipIf(testClockUnavailable() !== null)(
	"a plugin on a pg Pool reads and writes its own table through the SDK namespace (real PostgreSQL + Redis)",
	() => {
		let database: TestDatabase;
		let app: TestClockApp;

		beforeAll(async () => {
			database = await createTestDatabase();
			const { sql } = generateSQL({
				dialect: "postgres",
				schema: buildSchema({
					tables: {},
					plugins: pluginSchemasToSchemaPlugins([notes]),
				}),
			});
			for (const statement of sql) await database.pool.query(statement);
			app = await createTestClockApp({
				plugins: [notes],
				database,
				binding: "pool",
			});
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
			await database?.teardown();
		}, 120_000);

		test("a body call writes a row and a query call reads it back", async () => {
			// SAFETY: createTestClockApp registered `notes`, so senly carries its rpc namespace at runtime.
			const sdk = app.senly as typeof app.senly & NotesSdk;

			expect(
				await sdk.notes.add({ topic: "ops", text: "rotate keys" }),
			).toEqual({ saved: true });
			expect(await sdk.notes.list({ topic: "ops" })).toEqual({
				texts: ["rotate keys"],
			});
			expect(await sdk.notes.list({ topic: "sales" })).toEqual({ texts: [] });
		}, 60_000);
	},
);
