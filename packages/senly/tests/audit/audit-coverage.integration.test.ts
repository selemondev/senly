import { AuditAction, AuditActor, EventsEnum } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { atomicStateChange } from "@/core/atom/atomic-state-change";
import type { CoreEventInput } from "@/core/db/adapters/internal/adapter-event-types";
import { stripPrefix } from "@/core/db/utils";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

describe.skipIf(skip !== null)(
	"money-moving audit coverage (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const refundId = () => `ref_${crypto.randomUUID()}`;

		const rowsFor = async (objectId: string) =>
			(
				await kit.pool.query<{
					actor_type: string;
					action: string;
					actor_id: string | null;
				}>(
					`select actor_type, action, actor_id from audit_logs where object_id in ($1, $2) order by created_at`,
					[objectId, stripPrefix(objectId)],
				)
			).rows;

		const refundEvent = (id: string): CoreEventInput =>
			// SAFETY: the audit guard reads only object_type and object_id, so a partial refund snapshot is enough.
			({
				type: EventsEnum.REFUND_CREATED,
				data: { refund: { id } },
				object_type: "refund",
				object_id: id,
				api_version: "2026-11-26",
			}) as unknown as CoreEventInput;

		test("a money change that writes no audit row gets one from its event", async () => {
			const id = refundId();

			await atomicStateChange(kit.adapter, kit.internalAdapter, {
				execute: async () => id,
				event: () => refundEvent(id),
			});

			expect(await rowsFor(id)).toEqual([
				{
					actor_type: AuditActor.SYSTEM,
					action: AuditAction.CREATE,
					actor_id: null,
				},
			]);
		});

		test("a money change that writes its own audit row, directly or in a nested change, keeps only that row", async () => {
			const direct = refundId();
			const nested = refundId();

			await atomicStateChange(kit.adapter, kit.internalAdapter, {
				execute: async () => direct,
				event: () => refundEvent(direct),
				afterEvent: async () => {
					await kit.internalAdapter.createAuditLog({
						action: AuditAction.CREATE,
						actor_type: AuditActor.OPERATOR,
						actor_id: "ops-wanjiku",
						object_type: "refund",
						object_id: direct,
					});
				},
			});
			await atomicStateChange(kit.adapter, kit.internalAdapter, {
				execute: async () => {
					await atomicStateChange(kit.adapter, kit.internalAdapter, {
						execute: () =>
							kit.internalAdapter.createAuditLog({
								action: AuditAction.CREATE,
								actor_type: AuditActor.CUSTOMER,
								actor_id: "cus_member",
								object_type: "refund",
								object_id: nested,
							}),
						event: () => null,
					});
					return nested;
				},
				event: () => refundEvent(nested),
			});

			expect(await rowsFor(direct)).toEqual([
				{
					actor_type: AuditActor.OPERATOR,
					action: AuditAction.CREATE,
					actor_id: "ops-wanjiku",
				},
			]);
			expect(await rowsFor(nested)).toEqual([
				{
					actor_type: AuditActor.CUSTOMER,
					action: AuditAction.CREATE,
					actor_id: "cus_member",
				},
			]);
		});
	},
);
