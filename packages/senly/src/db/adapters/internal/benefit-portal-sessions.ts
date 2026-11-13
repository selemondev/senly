import { realClock } from "@/core/context/clock";
import type { AdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix, toUnix } from "@/core/db/utils";
import type { BenefitPortalSessionResponse } from "@/core/schemas";
import type { DbBenefitPortalSession } from "@/core/types/db/schema/db";

export interface BenefitPortalSessionMethods {
	createBenefitPortalSession(input: {
		customer_id: string;
		expires_at: Date;
	}): Promise<BenefitPortalSessionResponse>;
	findBenefitPortalSessionById(
		session_id: string,
	): Promise<BenefitPortalSessionResponse | null>;
	revokeBenefitPortalSession(session_id: string): Promise<{
		session: BenefitPortalSessionResponse;
		revoked: boolean;
	} | null>;
}

const toResponse = (
	row: DbBenefitPortalSession,
): BenefitPortalSessionResponse => ({
	id: addPrefix("benefit_portal_sessions", row.id),
	object: "benefit_portal_session",
	customer_id: addPrefix("customers", row.customer_id),
	expires_at: toUnix(row.expires_at) ?? 0,
	revoked_at: toUnix(row.revoked_at),
	created_at: toUnix(row.created_at) ?? 0,
});

export const createBenefitPortalSessionMethods = ({
	create,
	findOne,
	update,
}: Pick<
	AdapterOperations,
	"create" | "findOne" | "update"
>): BenefitPortalSessionMethods => {
	const findById = (sessionId: string) =>
		findOne("benefit_portal_sessions", [
			{ field: "id", value: stripPrefix(sessionId) },
		]);

	return {
		createBenefitPortalSession: async (input) => {
			const at = realClock.now();
			return toResponse(
				await create("benefit_portal_sessions", {
					customer_id: stripPrefix(input.customer_id),
					expires_at: input.expires_at,
					created_at: at,
					updated_at: at,
				}),
			);
		},

		findBenefitPortalSessionById: async (sessionId) => {
			const row = await findById(sessionId);
			return row ? toResponse(row) : null;
		},

		revokeBenefitPortalSession: async (sessionId) => {
			const at = realClock.now();
			const revoked = await update(
				"benefit_portal_sessions",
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
