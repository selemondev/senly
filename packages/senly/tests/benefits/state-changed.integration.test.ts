import { EventsEnum } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { emitCustomerStateChanged } from "@/core/benefits/state-changed";
import { runWithTransaction } from "@/core/context";
import { stripPrefix } from "@/core/db/utils";
import { webhookEndpointCreateRequestSchema } from "@/core/schemas";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { withEndpointSecret } from "@/test-support/endpoint-secret";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

interface EventRow {
	type: string;
	data: { customer_id: string; version: number };
	object_type: string | null;
	object_id: string | null;
	api_version: string;
	idempotency_key: string;
	request_id: string | null;
}

interface ThinDeliveryPayload {
	type: string;
	object_type: string;
	object_id: string;
}

describe.skipIf(skip !== null)(
	"customer.state_changed emitter (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let seq = 0;

		const emitCtx = (requestId?: string) => ({
			internalAdapter: kit.internalAdapter,
			version: DEFAULT_VERSION,
			requestId,
		});

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `state-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const stateEvents = async (customerId: string) => {
			const { rows } = await kit.pool.query<EventRow>(
				`select type, data, object_type, object_id, api_version, idempotency_key, request_id
				 from events where type = $1 and data->>'customer_id' = $2
				 order by (data->>'version')::int`,
				[EventsEnum.CUSTOMER_STATE_CHANGED, customerId],
			);
			return rows;
		};

		const customerRow = async (customerId: string) => {
			const { rows } = await kit.pool.query<{
				state_version: number;
				updated_at: Date;
			}>("select state_version, updated_at from customers where id = $1", [
				stripPrefix(customerId),
			]);
			return rows[0];
		};

		test("writes one event with customer_id and version", async () => {
			const customer = await seedCustomer();
			const before = await customerRow(customer.id);

			const version = await runWithTransaction(kit.adapter, () =>
				emitCustomerStateChanged(emitCtx("req_state_1"), customer.id),
			);

			expect(version).toBe(1);
			const events = await stateEvents(customer.id);
			expect(events).toHaveLength(1);
			expect(events[0]?.data).toEqual({ customer_id: customer.id, version: 1 });
			expect(events[0]?.api_version).toBe(DEFAULT_VERSION);
			expect(events[0]?.request_id).toBe("req_state_1");
			expect(events[0]?.idempotency_key).toMatch(
				/^customer\.state_changed:.+:[0-9a-f]{16}$/,
			);

			const after = await customerRow(customer.id);
			expect(after?.state_version).toBe(1);
			expect(after?.updated_at.getTime()).toBe(before?.updated_at.getTime());

			const second = await runWithTransaction(kit.adapter, () =>
				emitCustomerStateChanged(emitCtx(), customer.id),
			);
			expect(second).toBe(2);
			expect(
				(await stateEvents(customer.id)).map((e) => e.data.version),
			).toEqual([1, 2]);
		});

		test("object_type is customer and a THIN endpoint delivery carries object_id", async () => {
			const customer = await seedCustomer();
			const thin = await kit.internalAdapter.createWebhookEndpoint(
				withEndpointSecret(
					webhookEndpointCreateRequestSchema.parse({
						url: `https://hooks.example.com/state/thin/${seq}`,
						enabled_events: [EventsEnum.CUSTOMER_STATE_CHANGED],
						api_version: DEFAULT_VERSION,
					}),
				),
			);
			await kit.pool.query(
				"update webhook_endpoints set event_shape = 'thin' where id = $1",
				[stripPrefix(thin.id)],
			);

			await runWithTransaction(kit.adapter, () =>
				emitCustomerStateChanged(emitCtx(), customer.id),
			);

			const [event] = await stateEvents(customer.id);
			expect(event?.object_type).toBe("customer");
			expect(event?.object_id).toBe(stripPrefix(customer.id));

			const { rows } = await kit.pool.query<{
				payload: ThinDeliveryPayload;
			}>("select payload from webhook_deliveries where endpoint_id = $1", [
				stripPrefix(thin.id),
			]);
			expect(rows).toHaveLength(1);
			const payload = rows[0]?.payload;
			expect(payload).toMatchObject({
				type: EventsEnum.CUSTOMER_STATE_CHANGED,
				object_type: "customer",
				object_id: stripPrefix(customer.id),
			});
			expect(payload).not.toHaveProperty("data");
		});

		test("throws outside a transaction", async () => {
			const customer = await seedCustomer();

			await expect(
				emitCustomerStateChanged(emitCtx(), customer.id),
			).rejects.toThrow(/inside runWithTransaction/);

			expect((await customerRow(customer.id))?.state_version).toBe(0);
			expect(await stateEvents(customer.id)).toHaveLength(0);
		});

		test("rolls back with its transaction", async () => {
			const customer = await seedCustomer();

			await expect(
				runWithTransaction(kit.adapter, async () => {
					await emitCustomerStateChanged(emitCtx(), customer.id);
					throw new Error("change failed after emitting");
				}),
			).rejects.toThrow("change failed after emitting");

			expect(await stateEvents(customer.id)).toHaveLength(0);
			expect(
				await kit.internalAdapter.findCustomerStateVersion(customer.id),
			).toBe(0);
		});

		test("skips a deleted customer without throwing", async () => {
			const customer = await seedCustomer();
			await kit.internalAdapter.deleteCustomer(customer.id);

			const version = await runWithTransaction(kit.adapter, () =>
				emitCustomerStateChanged(emitCtx(), customer.id),
			);

			expect(version).toBeNull();
			expect(await stateEvents(customer.id)).toHaveLength(0);
		});

		test("concurrent emitters get strictly increasing versions", async () => {
			const customer = await seedCustomer();
			const ITERATIONS = 50;
			const deadlocks = async () => {
				const { rows } = await kit.pool.query<{ deadlocks: string }>(
					"select deadlocks from pg_stat_database where datname = current_database()",
				);
				return Number(rows[0]?.deadlocks ?? 0);
			};
			const deadlocksBefore = await deadlocks();

			const emitter = async () => {
				const versions: number[] = [];
				for (let i = 0; i < ITERATIONS; i++) {
					const version = await runWithTransaction(kit.adapter, () =>
						emitCustomerStateChanged(emitCtx(), customer.id),
					);
					if (version === null) throw new Error("customer was not found");
					versions.push(version);
				}
				return versions;
			};

			const [first, second] = await Promise.all([emitter(), emitter()]);

			for (const versions of [first, second]) {
				for (let i = 1; i < versions.length; i++) {
					const previous = versions[i - 1];
					if (previous === undefined) throw new Error("missing prior version");
					expect(versions[i]).toBeGreaterThan(previous);
				}
			}
			const expected = Array.from({ length: ITERATIONS * 2 }, (_, i) => i + 1);
			expect([...first, ...second].sort((a, b) => a - b)).toEqual(expected);
			expect(
				(await stateEvents(customer.id)).map((e) => e.data.version),
			).toEqual(expected);
			expect((await customerRow(customer.id))?.state_version).toBe(
				ITERATIONS * 2,
			);
			expect(await deadlocks()).toBe(deadlocksBefore);
		}, 60_000);
	},
);
