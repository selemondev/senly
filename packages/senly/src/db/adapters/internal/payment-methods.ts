import { ApiError } from "@senly/errors";

import { realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import {
	createTimestampPair,
	paymentMethodChanged,
} from "@/core/db/adapters/internal/adapter-shared";
import { paymentMethodResponse } from "@/core/db/adapters/internal/responses/catalog";
import { addPrefix } from "@/core/db/utils";
import type {
	PaymentMethodListResponse,
	PaymentMethodResponse,
} from "@/core/schemas";
import { payerHash } from "@/core/security/instance-key";
import type {
	AdapterList,
	InternalAdapter,
	PaymentMethodRecordInput,
} from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import { type Metadata } from "@/core/utils/metadata";

type PaymentMethodsMethodKeys =
	| "createPaymentMethod"
	| "findPaymentMethodById"
	| "findPaymentMethodPayer"
	| "findPaymentMethodByCustomerPayer"
	| "updatePaymentMethod"
	| "attachPaymentMethod"
	| "detachPaymentMethod"
	| "deletePaymentMethod"
	| "listPaymentMethods"
	| "findPaymentMethodsByCustomer"
	| "updatePaymentMethodLastUsed";

export const createPaymentMethodsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, PaymentMethodsMethodKeys> => {
	const { create, cursorPage, findMany, findOne, options, update } = ctx;

	const instanceSecret = (): string => {
		if (!options.instanceSecret) {
			throw new Error(
				"Payment methods store a keyed hash of the payer and need the instance secret: pass it as the internal adapter's `instanceSecret` option.",
			);
		}
		return options.instanceSecret;
	};

	return {
		createPaymentMethod: async (
			method: PaymentMethodRecordInput,
		): Promise<PaymentMethodResponse> => {
			const timestamps = createTimestampPair();
			const existingMethods = await findMany("payment_methods", [
				{ field: "customer_id", value: method.customer_id },
				{ field: "deleted", value: false },
			]);
			const response = await create("payment_methods", {
				customer_id: method.customer_id,
				payer_type: method.payer.type,
				payer_identifier: method.payer.value,
				payer_hash: payerHash(instanceSecret(), method.payer),
				payment_provider: method.provider,
				is_default: !existingMethods.length ? true : false,
				metadata: method.metadata ?? {},
				deleted: false,
				...timestamps,
			});

			if (response.is_default) {
				await update(
					"customers",
					[{ field: "id", value: method.customer_id }],
					{ payment_method_id: response.id },
				);
			}

			return paymentMethodResponse(response);
		},

		findPaymentMethodById: async (methodId) => {
			const response = await findOne("payment_methods", [
				{ field: "id", value: methodId },
				{ field: "deleted", value: false },
			]);

			if (!response) return null;

			return paymentMethodResponse(response);
		},

		findPaymentMethodPayer: async (methodId) => {
			const response = await findOne("payment_methods", [
				{ field: "id", value: methodId },
				{ field: "deleted", value: false },
			]);
			if (!response) return null;
			const payerType =
				response.payer_type === "phone" || response.payer_type === "address"
					? response.payer_type
					: null;
			return {
				id: addPrefix("payment_methods", response.id),
				customer_id: response.customer_id
					? addPrefix("customers", response.customer_id)
					: null,
				provider: response.payment_provider,
				payer:
					payerType && response.payer_identifier
						? { type: payerType, value: response.payer_identifier }
						: null,
			};
		},

		findPaymentMethodByCustomerPayer: async (customerId, payer) => {
			const response = await findOne("payment_methods", [
				{ field: "customer_id", value: customerId },
				{ field: "payer_type", value: payer.type },
				{ field: "payer_identifier", value: payer.value },
				{ field: "deleted", value: false },
			]);

			if (!response) return null;

			return paymentMethodResponse(response);
		},

		updatePaymentMethod: async (
			methodId: string,
			data: { metadata?: Metadata | undefined },
		): Promise<PaymentMethodResponse> => {
			const response = await update(
				"payment_methods",
				[
					{ field: "id", value: methodId },
					{ field: "deleted", value: false },
				],
				data.metadata !== undefined ? { metadata: data.metadata } : {},
			);

			if (!response) {
				throw new ApiError(
					`No payment method found with id: '${addPrefix("payment_methods", methodId)}'`,
					"PAYMENT_METHOD_NOT_FOUND",
					404,
				);
			}

			return paymentMethodResponse(response);
		},

		attachPaymentMethod: async (
			methodId: string,
			data: { customer_id: string },
		): Promise<PaymentMethodResponse> => {
			const existingMethods = await findMany("payment_methods", [
				{ field: "customer_id", value: data.customer_id },
				{ field: "deleted", value: false },
			]);

			const response = await update(
				"payment_methods",
				[
					{ field: "id", value: methodId },
					{ field: "customer_id", value: null },
					{ field: "deleted", value: false },
				],
				{
					customer_id: data.customer_id,
					is_default: existingMethods.length === 0,
				},
			);

			if (!response) {
				throw new Error("PAYMENT_METHOD_NOT_ATTACHABLE");
			}

			if (response.is_default) {
				await update("customers", [{ field: "id", value: data.customer_id }], {
					payment_method_id: response.id,
				});
			}

			return paymentMethodResponse(response);
		},

		detachPaymentMethod: async (
			methodId: string,
			customerId: string,
		): Promise<PaymentMethodResponse> => {
			const owned: Where[] = [
				{ field: "id", value: methodId },
				{ field: "customer_id", value: customerId },
				{ field: "deleted", value: false },
			];
			const [existing] = await findMany("payment_methods", owned, {
				lock: "update",
			});
			const response = existing
				? await update("payment_methods", owned, {
						customer_id: null,
						is_default: false,
					})
				: null;
			if (!existing || !response) {
				throw paymentMethodChanged(methodId, "detached");
			}

			if (existing.is_default && existing.customer_id) {
				const next = await findMany(
					"payment_methods",
					[
						{ field: "customer_id", value: existing.customer_id },
						{ field: "deleted", value: false },
						{ field: "id", value: methodId, operator: "ne" },
					],
					{
						limit: 1,
						sortBy: { field: "created_at", direction: "desc" },
					},
				);

				const promoted =
					next.length > 0
						? await update(
								"payment_methods",
								[
									{ field: "id", value: next[0]!.id },
									{ field: "deleted", value: false },
								],
								{ is_default: true },
							)
						: null;

				await update(
					"customers",
					[{ field: "id", value: existing.customer_id }],
					{ payment_method_id: promoted ? promoted.id : null },
				);
			}

			return paymentMethodResponse(response);
		},

		deletePaymentMethod: async (methodId: string) => {
			const deleted = await update(
				"payment_methods",
				[
					{ field: "id", value: methodId },
					{ field: "customer_id", value: null },
					{ field: "deleted", value: false },
				],
				{
					deleted: true,
					deleted_at: realClock.now(),
					is_default: false,
				},
			);
			if (!deleted) throw paymentMethodChanged(methodId, "deleted");

			return {
				id: addPrefix("payment_methods", methodId),
				object: "payment_method",
				deleted: true,
			};
		},

		listPaymentMethods: async (
			limit?: number,
			starting_after?: string,
			ending_before?: string,
			where?: { customer_id?: string; provider?: string },
		): Promise<AdapterList<PaymentMethodListResponse>> => {
			const pageSize = limit ?? 10;

			const filters: Where[] = [{ field: "deleted", value: false }];

			if (where?.customer_id) {
				filters.push({ field: "customer_id", value: where.customer_id });
			}
			if (where?.provider) {
				filters.push({ field: "payment_provider", value: where.provider });
			}
			const { rows, hasMore } = await cursorPage("payment_methods", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
			});

			return {
				object: "list",
				data: rows.map((pm) => paymentMethodResponse(pm)),
				has_more: hasMore,
			};
		},

		findPaymentMethodsByCustomer: async (customerId) => {
			const response = await findMany("payment_methods", [
				{ field: "customer_id", value: customerId },
				{ field: "deleted", value: false },
			]);
			return response.length
				? response.map((rp) => paymentMethodResponse(rp))
				: [];
		},

		updatePaymentMethodLastUsed: async (
			methodId: string,
		): Promise<PaymentMethodResponse> => {
			const response = await update(
				"payment_methods",
				[{ field: "id", value: methodId }],
				{ last_used_at: realClock.now() },
			);

			if (!response) {
				throw new Error("Payment method not found");
			}

			return paymentMethodResponse(response);
		},
	};
};
