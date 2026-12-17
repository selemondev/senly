import { UsageAggregation } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { runWithTransaction } from "@/core/context";
import { exportCustomerData } from "@/core/customers/privacy";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import { meterCreateSchema } from "@/core/schemas";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const auditContext = { apiVersion: DEFAULT_VERSION, requestId: "req_export" };

describe.skipIf(integrationUnavailableReason() !== null)(
	"customer data export of meter credits and usage limits (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 60_000);

		test("lists each meter credit with its remainder and adjustments, and each limit counter with its changes", async () => {
			const customer = await kit.internalAdapter.createCustomer({
				email: "export-usage@example.com",
				first_name: "Akinyi",
				phone_number: "+254700000901",
			});
			const meter = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: "API calls",
					slug: "api_calls_export",
					event_name: "api.call",
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
					active: true,
				}),
			);
			const kept = await kit.internalAdapter.insertCustomerMeterCredit({
				customer_id: stripPrefix(customer.id),
				meter_id: stripPrefix(meter.id),
				amount: 500,
				description: "Welcome credit",
			});
			const expired = await kit.internalAdapter.insertCustomerMeterCredit({
				customer_id: stripPrefix(customer.id),
				meter_id: stripPrefix(meter.id),
				amount: 200,
				expires_in_days: 30,
			});
			await kit.unguardedQuery(
				["customer_meter_credits"],
				"update customer_meter_credits set expires_at = now() - interval '1 hour' where id = $1",
				[stripPrefix(expired.id)],
			);
			await kit.pool.query(
				"update customer_meter_credit_remainders set expires_at = now() - interval '1 hour', expiry_due_at = now() - interval '1 hour' where customer_meter_credit_id = $1",
				[stripPrefix(expired.id)],
			);
			await kit.internalAdapter.expireMeterCredit(stripPrefix(expired.id));
			await runWithTransaction(kit.adapter, async () => {
				await kit.internalAdapter.applyLimitUsageChange({
					customer_id: customer.id,
					key: "seats",
					idempotency_key: "seats-add-3",
					operation: "add",
					amount: 3,
					limit: null,
				});
				await kit.internalAdapter.applyLimitUsageChange({
					customer_id: customer.id,
					key: "seats",
					idempotency_key: "seats-set-2",
					operation: "set",
					amount: 2,
					limit: null,
				});
			});

			const exported = await exportCustomerData(
				kit.adapter,
				kit.internalAdapter,
				customer.id,
				auditContext,
			);

			expect(exported.meter_credits).toEqual([
				expect.objectContaining({
					id: addPrefix("customer_meter_credits", stripPrefix(kept.id)),
					meter_id: meter.id,
					amount: 500,
					remaining: 500,
					description: "Welcome credit",
					adjustments: [],
				}),
				expect.objectContaining({
					id: addPrefix("customer_meter_credits", stripPrefix(expired.id)),
					amount: 200,
					remaining: 0,
					adjustments: [
						expect.objectContaining({
							amount: -200,
							reason: "credit_expired",
						}),
					],
				}),
			]);
			expect(exported.limit_usage_counters).toEqual([
				expect.objectContaining({
					counter_key: "seats",
					used: 2,
					changes: [
						expect.objectContaining({
							operation: "add",
							amount: 3,
							used_after: 3,
						}),
						expect.objectContaining({
							operation: "set",
							amount: 2,
							used_after: 2,
						}),
					],
				}),
			]);
		}, 60_000);
	},
);
