import type { SubscriptionStatus } from "@senly/shared";

import { realClock } from "@/core/context/clock";
import type { AdapterOperations } from "@/core/db/hooks";
import type { PortalSessionKind } from "@/core/db/utils";
import {
	addPortalSessionPrefix,
	addPrefix,
	stripPrefix,
	toUnix,
} from "@/core/db/utils";
import type {
	BenefitPortalSessionResponse,
	CustomerPortalSessionResponse,
} from "@/core/schemas";
import type { Where } from "@/core/types/db/adapter";
import type { DbPortalSession } from "@/core/types/db/schema/db";

import type { CursorPager } from "./pagination";

export type PortalSessionResponses = {
	billing: CustomerPortalSessionResponse;
	benefits: BenefitPortalSessionResponse;
};

export interface PortalSessionMethods {
	createPortalSession<K extends PortalSessionKind>(
		kind: K,
		input: { customer_id: string; expires_at: Date },
	): Promise<PortalSessionResponses[K]>;
	findPortalSessionById<K extends PortalSessionKind>(
		kind: K,
		session_id: string,
	): Promise<PortalSessionResponses[K] | null>;
	listPortalSessions<K extends PortalSessionKind>(
		kind: K,
		customer_id: string,
		page: { limit: number; starting_after?: string | undefined },
	): Promise<{
		object: "list";
		data: PortalSessionResponses[K][];
		has_more: boolean;
	}>;
	revokeLivePortalSessions<K extends PortalSessionKind>(
		kind: K,
		customer_id: string,
	): Promise<PortalSessionResponses[K][]>;
	revokePortalSession<K extends PortalSessionKind>(
		kind: K,
		session_id: string,
	): Promise<{ session: PortalSessionResponses[K]; revoked: boolean } | null>;
	moveSubscriptionPaymentMethod(
		subscription_id: string,
		payment_method_id: string,
		statuses: readonly SubscriptionStatus[],
	): Promise<boolean>;
}

const OBJECT_BY_KIND = {
	billing: "customer_portal_session",
	benefits: "benefit_portal_session",
} as const satisfies {
	[K in PortalSessionKind]: PortalSessionResponses[K]["object"];
};

const toResponse = <K extends PortalSessionKind>(
	kind: K,
	row: DbPortalSession,
): PortalSessionResponses[K] =>
	// SAFETY: id and object both come from `kind`, so the row matches PortalSessionResponses[K].
	({
		id: addPortalSessionPrefix(kind, row.id),
		object: OBJECT_BY_KIND[kind],
		customer_id: addPrefix("customers", row.customer_id),
		expires_at: toUnix(row.expires_at) ?? 0,
		revoked_at: toUnix(row.revoked_at),
		created_at: toUnix(row.created_at) ?? 0,
	}) as PortalSessionResponses[K];

export const createPortalSessionMethods = ({
	create,
	findMany,
	findOne,
	update,
	updateMany,
	cursorPage,
}: Pick<
	AdapterOperations,
	"create" | "findMany" | "findOne" | "update" | "updateMany"
> & { cursorPage: CursorPager }): PortalSessionMethods => {
	const byId = (kind: PortalSessionKind, sessionId: string): Where[] => [
		{ field: "id", value: stripPrefix(sessionId) },
		{ field: "kind", value: kind },
	];

	return {
		createPortalSession: async (kind, input) => {
			const at = realClock.now();
			return toResponse(
				kind,
				await create("portal_sessions", {
					kind,
					customer_id: stripPrefix(input.customer_id),
					expires_at: input.expires_at,
					created_at: at,
					updated_at: at,
				}),
			);
		},

		findPortalSessionById: async (kind, sessionId) => {
			const row = await findOne("portal_sessions", byId(kind, sessionId));
			return row ? toResponse(kind, row) : null;
		},

		listPortalSessions: async (kind, customerId, page) => {
			const { rows, hasMore } = await cursorPage(
				"portal_sessions",
				[
					{ field: "customer_id", value: stripPrefix(customerId) },
					{ field: "kind", value: kind },
				],
				{
					limit: page.limit,
					startingAfter: page.starting_after,
					endingBefore: undefined,
				},
			);
			return {
				object: "list" as const,
				data: rows.map((row) => toResponse(kind, row)),
				has_more: hasMore,
			};
		},

		revokeLivePortalSessions: async (kind, customerId) => {
			const at = realClock.now();
			const live: Where[] = [
				{ field: "customer_id", value: stripPrefix(customerId) },
				{ field: "kind", value: kind },
				{ field: "revoked_at", value: null },
				{ field: "expires_at", value: at, operator: "gt" },
			];
			const rows = await findMany("portal_sessions", live);
			if (rows.length === 0) return [];
			await updateMany("portal_sessions", live, {
				revoked_at: at,
				updated_at: at,
			});
			return rows.map((row) => toResponse(kind, { ...row, revoked_at: at }));
		},

		revokePortalSession: async (kind, sessionId) => {
			const at = realClock.now();
			const revoked = await update(
				"portal_sessions",
				[...byId(kind, sessionId), { field: "revoked_at", value: null }],
				{ revoked_at: at, updated_at: at },
			);
			if (revoked) {
				return { session: toResponse(kind, revoked), revoked: true };
			}
			const existing = await findOne("portal_sessions", byId(kind, sessionId));
			return existing
				? { session: toResponse(kind, existing), revoked: false }
				: null;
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
	};
};
