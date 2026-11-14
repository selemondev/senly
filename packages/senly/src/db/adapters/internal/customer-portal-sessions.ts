import type { SubscriptionStatus } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import type { AdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import type { CustomerPortalSessionResponse } from "@/core/schemas";
import type { Where } from "@/core/types/db/adapter";
import type { DbCustomerPortalSession } from "@/core/types/db/schema/db";

import type { CursorPager } from "./pagination";

export interface CustomerPortalSessionMethods {
	createCustomerPortalSession(input: {
		customer_id: string;
		expires_at: Date;
	}): Promise<CustomerPortalSessionResponse>;
	findCustomerPortalSessionById(
		session_id: string,
	): Promise<CustomerPortalSessionResponse | null>;
	listCustomerPortalSessions(
		customer_id: string,
		page: { limit: number; starting_after?: string | undefined },
	): Promise<{
		object: "list";
		data: CustomerPortalSessionResponse[];
		has_more: boolean;
	}>;
	revokeLiveCustomerPortalSessions(
		customer_id: string,
	): Promise<CustomerPortalSessionResponse[]>;
	moveSubscriptionPaymentMethod(
		subscription_id: string,
		payment_method_id: string,
		statuses: readonly SubscriptionStatus[],
	): Promise<boolean>;
	revokeCustomerPortalSession(session_id: string): Promise<{
		session: CustomerPortalSessionResponse;
		revoked: boolean;
	} | null>;
}

const toResponse = (
	row: DbCustomerPortalSession,
): CustomerPortalSessionResponse => ({
	id: addPrefix("customer_portal_sessions", row.id),
	object: "customer_portal_session",
	customer_id: addPrefix("customers", row.customer_id),
	expires_at: toUnix(row.expires_at) ?? 0,
	revoked_at: toUnix(row.revoked_at),
	created_at: toUnix(row.created_at) ?? 0,
});

export const createCustomerPortalSessionMethods = ({
	create,
	findMany,
	findOne,
	update,
	updateMany,
	cursorPage,
}: Pick<
	AdapterOperations,
	"create" | "findMany" | "findOne" | "update" | "updateMany"
> & { cursorPage: CursorPager }): CustomerPortalSessionMethods => {
	const findById = (sessionId: string) =>
		findOne("customer_portal_sessions", [
			{ field: "id", value: stripPrefix(sessionId) },
		]);

	return {
		createCustomerPortalSession: async (input) => {
			const at = realClock.now();
			return toResponse(
				await create("customer_portal_sessions", {
					customer_id: stripPrefix(input.customer_id),
					expires_at: input.expires_at,
					created_at: at,
					updated_at: at,
				}),
			);
		},

		findCustomerPortalSessionById: async (sessionId) => {
			const row = await findById(sessionId);
			return row ? toResponse(row) : null;
		},

		listCustomerPortalSessions: async (customerId, page) => {
			const { rows, hasMore } = await cursorPage(
				"customer_portal_sessions",
				[{ field: "customer_id", value: stripPrefix(customerId) }],
				{
					limit: page.limit,
					startingAfter: page.starting_after,
					endingBefore: undefined,
				},
			);
			return {
				object: "list" as const,
				data: rows.map(toResponse),
				has_more: hasMore,
			};
		},

		revokeLiveCustomerPortalSessions: async (customerId) => {
			const at = realClock.now();
			const live: Where[] = [
				{ field: "customer_id", value: stripPrefix(customerId) },
				{ field: "revoked_at", value: null },
				{ field: "expires_at", value: at, operator: "gt" },
			];
			const rows = await findMany("customer_portal_sessions", live);
			if (rows.length === 0) return [];
			await updateMany("customer_portal_sessions", live, {
				revoked_at: at,
				updated_at: at,
			});
			return rows.map((row) => toResponse({ ...row, revoked_at: at }));
		},

		moveSubscriptionPaymentMethod: async (
			subscriptionId,
			paymentMethodId,
			statuses,
		) =>
			(await update(
				"subscriptions",
				[
					{ field: "id", value: stripPrefix(subscriptionId) },
					{ field: "status", operator: "in", value: [...statuses] },
				],
				{
					payment_method_id: stripPrefix(paymentMethodId),
					updated_at: realClock.now(),
				},
			)) !== null,

		revokeCustomerPortalSession: async (sessionId) => {
			const at = realClock.now();
			const revoked = await update(
				"customer_portal_sessions",
				[
					{ field: "id", value: stripPrefix(sessionId) },
					{ field: "revoked_at", value: null },
				],
				{ revoked_at: at, updated_at: at },
			);
			if (revoked) return { session: toResponse(revoked), revoked: true };
			const existing = await findById(sessionId);
			return existing
				? { session: toResponse(existing), revoked: false }
				: null;
		},
	};
};
