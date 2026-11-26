import { PaymentIntentStatus, TransactionStatus } from "@senly/shared";
import * as z from "zod";

import { realClock } from "@/core/context/clock";
import type { AdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type { CustomerDeleteResponse } from "@/core/schemas";
import type { Where } from "@/core/types/db/adapter";

const checkoutGuestMetadata = z.looseObject({
	created_by: z.literal("checkout"),
});

export interface GuestCustomerMethods {
	deleteAbandonedGuestCustomer(input: {
		customer_id: string;
		session_id: string;
		subscription_id: string | null;
	}): Promise<CustomerDeleteResponse | null>;
}

export const createGuestCustomerMethods = ({
	update,
	count,
}: Pick<AdapterOperations, "update" | "count">): GuestCustomerMethods => ({
	deleteAbandonedGuestCustomer: async (input) => {
		const customerId = stripPrefix(input.customer_id);
		const sessionId = stripPrefix(input.session_id);
		const subscriptionId = input.subscription_id
			? stripPrefix(input.subscription_id)
			: null;
		const live: Where[] = [
			{ field: "id", value: customerId },
			{ field: "deleted", value: false },
		];
		const locked = await update("customers", live, {
			updated_at: realClock.now(),
		});
		if (!locked) return null;
		if (
			!checkoutGuestMetadata.safeParse(locked.metadata).success ||
			(await count("customer_balances", [
				{ field: "customer_id", value: customerId },
				{ field: "balance", value: 0, operator: "gt" },
			])) > 0
		) {
			return null;
		}

		const owner: Where[] = [{ field: "customer_id", value: customerId }];
		const sessionOwned = (field: string, id: string | null): Where[] =>
			id ? [...owner, { field, value: id }] : owner;
		const exact = async (
			model: "subscriptions" | "invoices",
			field: string,
		): Promise<boolean> => {
			const all = await count(model, owner);
			if (all === 0) return true;
			if (!subscriptionId) return false;
			return all === (await count(model, sessionOwned(field, subscriptionId)));
		};

		if (
			(await count("checkout_sessions", [
				...owner,
				{ field: "id", value: sessionId, operator: "ne" },
			])) > 0 ||
			(await count("payment_intents", [
				...owner,
				{
					field: "status",
					value: PaymentIntentStatus.CANCELED,
					operator: "ne",
				},
			])) > 0 ||
			(await count("transactions", [
				...owner,
				{ field: "status", value: TransactionStatus.FAILED, operator: "ne" },
			])) > 0 ||
			!(await exact("subscriptions", "id")) ||
			!(await exact("invoices", "subscription_id"))
		) {
			return null;
		}

		const deleted = await update("customers", live, {
			deleted: true,
			deleted_at: realClock.now(),
		});
		if (!deleted) return null;
		return {
			id: addPrefix("customers", customerId),
			object: "customer",
			deleted: true,
		};
	},
});
