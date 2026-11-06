import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { router } from "@/core/api";
import type { PaymentContext } from "@/core/types/context";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const BASE = "https://api.acme.test/api/billing";
const UNKNOWN_ID = "00000000-0000-4000-8000-0000000000ff";

describe.skipIf(integrationUnavailableReason() !== null)(
	"list cursors over HTTP (real PostgreSQL)",
	() => {
		let database: TestDatabase;
		let handler: (request: Request) => Promise<Response>;

		beforeAll(async () => {
			database = await createTestDatabase();
			const noop = () => {};
			// SAFETY: list routes read only these context fields once rate limiting is off.
			const context = {
				appName: "Acme",
				baseURL: BASE,
				tunnelURL: "",
				version: "2026-08-27",
				adapter: database.adapter,
				internalAdapter: database.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				logger: { debug: noop, info: noop, warn: noop, error: noop },
				pluginNamespaces: {},
				plugins: [],
				pluginEvents: {},
				options: {
					appName: "Acme",
					baseURL: "https://api.acme.test",
					basePath: "/api/billing",
					version: "2026-08-27",
					rateLimit: { enabled: false },
				},
			} as unknown as PaymentContext;
			({ handler } = router(context));
		}, 120_000);

		afterAll(async () => {
			await database?.teardown();
		}, 120_000);

		beforeEach(async () => {
			await database.reset();
		});

		const get = async (path: string) => {
			const response = await handler(new Request(`${BASE}${path}`));
			return { status: response.status, body: await response.json() };
		};

		const seedEvents = async (count: number) => {
			const ids: string[] = [];
			for (let index = 0; index < count; index++) {
				const id = uuidv7();
				ids.push(id);
				await database.pool.query(
					`insert into events
					   (id, type, data, api_version, idempotency_key, delivery_count, created_at)
					 values ($1, 'customer.created', '{}', '2026-08-27', $2, 0, $3)`,
					[
						id,
						`evt-key-${id}`,
						new Date(Date.UTC(2026, 0, 1) + index * 60_000),
					],
				);
			}
			return ids;
		};

		it.each([
			["/events", "starting_after", "not-a-uuid"],
			["/events", "ending_before", "not-a-uuid"],
			["/events", "starting_after", "42"],
			["/events", "starting_after", `evt_${UNKNOWN_ID}`],
			["/events", "ending_before", UNKNOWN_ID],
			["/customers", "starting_after", "cus_not-a-uuid"],
			["/customers", "ending_before", `cus_${UNKNOWN_ID}`],
			["/invoice_line_items", "starting_after", "il_abc"],
			["/invoice_line_items", "ending_before", "il_999999"],
		])(
			"answers GET %s?%s=%s with 400 INVALID_CURSOR",
			async (path, param, cursor) => {
				await seedEvents(3);
				const { status, body } = await get(
					`${path}?${param}=${encodeURIComponent(cursor)}`,
				);
				expect(status).toBe(400);
				expect(body.error).toMatchObject({
					type: "invalid_request_error",
					code: "INVALID_CURSOR",
					status: 400,
					param,
					location: "query",
					action: expect.any(String),
				});
			},
		);

		it("pages events by a known cursor", async () => {
			const [, middle, newest] = await seedEvents(3);
			const { status, body } = await get(
				`/events?limit=1&starting_after=evt_${newest}`,
			);
			expect(status).toBe(200);
			expect(body.data.map((event: { id: string }) => event.id)).toEqual([
				`evt_${middle}`,
			]);
			expect(body.has_more).toBe(true);
		});
	},
);
