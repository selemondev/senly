import { type CursorParam, InvalidCursorError } from "@senly/errors";
import { BenefitFulfillmentStatus } from "@senly/shared";

import { REVOCABLE_ON_BENEFIT_DELETE_GRANT_STATUSES } from "@/core/benefits/grant-statuses";
import { runInSavepoint } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createTimestampPair } from "@/core/db/adapters/internal/adapter-shared";
import {
	benefitFileResponse,
	benefitFulfillmentResponse,
	benefitGrantResponse,
	benefitOauthLinkResponse,
	benefitResponse,
} from "@/core/db/adapters/internal/responses/benefits";
import { addPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type {
	BenefitGrantListResponse,
	BenefitListResponse,
	ProductBenefitResponse,
} from "@/core/schemas";
import type { AdapterList, InternalAdapter } from "@/core/types/context";
import type { Where } from "@/core/types/db/adapter";
import type { DbBenefitFulfillmentInsert } from "@/core/types/db/schema/db";

type BenefitsMethodKeys =
	| "createBenefit"
	| "findBenefitById"
	| "findBenefitsByIds"
	| "updateBenefit"
	| "softDeleteBenefit"
	| "countGrantedGrantsForBenefit"
	| "revokeUngrantedGrantsForBenefit"
	| "listBenefits"
	| "findProductBenefit"
	| "attachProductBenefit"
	| "detachProductBenefit"
	| "listProductBenefits"
	| "findBenefitsForProducts"
	| "findCarriedBenefitIds"
	| "findSeatBenefits"
	| "shareLockLiveBenefit"
	| "findBenefitGrantById"
	| "listBenefitGrants"
	| "findBenefitGrantByScope"
	| "findSeatBenefitGrant"
	| "findBenefitGrantsByPaymentIntent"
	| "createBenefitGrant"
	| "updateBenefitGrantStatusIfCurrent"
	| "findBenefitGrantsDueForExpiry"
	| "findGrantedBenefitGrantsForScope"
	| "findGrantedSeatBenefitGrants"
	| "findGrantedBenefitGrantsByCustomer"
	| "createBenefitFulfillment"
	| "findBenefitFulfillmentByGrantAndProvider"
	| "findBenefitFulfillmentsByGrant"
	| "findBenefitFulfillmentsByCustomer"
	| "findBenefitFulfillmentsByGrants"
	| "findStalePendingBenefitFulfillments"
	| "findStaleRetriableFailedBenefitFulfillments"
	| "updateBenefitFulfillmentStatusIfCurrent"
	| "upsertBenefitOauthLink"
	| "findBenefitOauthLink"
	| "findBenefitOauthLinkProviders"
	| "createBenefitFile"
	| "findBenefitFilesByBenefit"
	| "listBenefitFiles"
	| "findBenefitFilesByBenefits"
	| "findBenefitFileById"
	| "deleteBenefitFile";

export const createBenefitsMethods = (
	ctx: AdapterContext,
): Pick<InternalAdapter, BenefitsMethodKeys> => {
	const {
		count,
		create,
		cursorPage,
		findAll,
		findMany,
		findOne,
		remove,
		update,
		updateMany,
	} = ctx;

	return {
		createBenefit: async (benefit) => {
			const timestamps = createTimestampPair();
			const result = await create("benefits", {
				type: benefit.type,
				name: benefit.name,
				slug: benefit.slug,
				description: benefit.description ?? null,
				properties: benefit.properties ?? {},
				active: benefit.active ?? true,
				metadata: benefit.metadata ?? null,
				...timestamps,
			});
			return benefitResponse(result);
		},

		findBenefitById: async (benefitId) => {
			const result = await findOne("benefits", [
				{ field: "id", value: benefitId },
				{ field: "deleted", value: false },
			]);
			return result ? benefitResponse(result) : null;
		},

		findBenefitsByIds: async (benefitIds) => {
			if (benefitIds.length === 0) return [];
			const results = await findMany(
				"benefits",
				[
					{ field: "id", value: benefitIds, operator: "in" },
					{ field: "deleted", value: false },
				],
				{ limit: benefitIds.length },
			);
			return results.map(benefitResponse);
		},

		updateBenefit: async (benefitId, data) => {
			const result = await update(
				"benefits",
				[
					{ field: "id", value: benefitId },
					{ field: "deleted", value: false },
				],
				data,
			);
			if (!result) throw new Error(`Benefit ${benefitId} not found`);
			return benefitResponse(result);
		},

		softDeleteBenefit: async (benefitId) => {
			const result = await update(
				"benefits",
				[
					{ field: "id", value: benefitId },
					{ field: "deleted", value: false },
				],
				{ deleted: true, deleted_at: realClock.now(), active: false },
			);
			return result ? benefitResponse(result) : null;
		},

		countGrantedGrantsForBenefit: async (benefitId) => {
			return count("benefit_grants", [
				{ field: "benefit_id", value: benefitId },
				{ field: "status", value: "GRANTED" },
			]);
		},

		revokeUngrantedGrantsForBenefit: async (benefitId) => {
			return updateMany(
				"benefit_grants",
				[
					{ field: "benefit_id", value: benefitId },
					{
						field: "status",
						value: REVOCABLE_ON_BENEFIT_DELETE_GRANT_STATUSES,
						operator: "in",
					},
				],
				{ status: "REVOKED", revoked_at: now() },
			);
		},

		listBenefits: async (limit, starting_after, ending_before, where) => {
			const filters: Where[] = [{ field: "deleted", value: false }];
			if (where?.type) filters.push({ field: "type", value: where.type });
			if (where?.active !== undefined)
				filters.push({ field: "active", value: where.active });
			const { rows: results, hasMore } = await cursorPage("benefits", filters, {
				limit,
				startingAfter: starting_after,
				endingBefore: ending_before,
			});

			return {
				object: "list" as const,
				data: results.map(benefitResponse),
				has_more: hasMore,
			} satisfies AdapterList<BenefitListResponse>;
		},

		findProductBenefit: async (productId, benefitId) => {
			const result = await findOne("product_benefits", [
				{ field: "product_id", value: productId },
				{ field: "benefit_id", value: benefitId },
			]);
			return result
				? {
						product_id: result.product_id,
						benefit_id: result.benefit_id,
						created_at: result.created_at,
					}
				: null;
		},

		attachProductBenefit: async (productId, benefitId) => {
			const created = await create("product_benefits", {
				product_id: productId,
				benefit_id: benefitId,
			});
			const benefit = await findOne("benefits", [
				{ field: "id", value: benefitId },
			]);
			if (!benefit) throw new Error(`Benefit ${benefitId} not found`);
			return {
				object: "product_benefit" as const,
				product_id: addPrefix("products", created.product_id),
				benefit_id: addPrefix("benefits", created.benefit_id),
				benefit: benefitResponse(benefit),
				created_at: Math.floor(created.created_at.getTime() / 1000),
			} satisfies ProductBenefitResponse;
		},

		detachProductBenefit: async (productId, benefitId) => {
			const existing = await findOne("product_benefits", [
				{ field: "product_id", value: productId },
				{ field: "benefit_id", value: benefitId },
			]);
			if (!existing) return false;
			await remove("product_benefits", [{ field: "id", value: existing.id }]);
			return true;
		},

		listProductBenefits: async (
			productId,
			limit,
			starting_after,
			ending_before,
		) => {
			const linkCursor = async (
				param: CursorParam,
				benefitId: string | undefined,
			) => {
				if (benefitId === undefined) return undefined;
				const link = await findOne("product_benefits", [
					{ field: "product_id", value: productId },
					{ field: "benefit_id", value: benefitId },
				]);
				if (!link) throw new InvalidCursorError(param);
				return link.id;
			};
			const linkedBenefitIds = (
				await findMany("product_benefits", [
					{ field: "product_id", value: productId },
				])
			).map((link) => link.benefit_id);
			const deletedBenefitIds =
				linkedBenefitIds.length === 0
					? []
					: (
							await findMany("benefits", [
								{ field: "id", value: linkedBenefitIds, operator: "in" },
								{ field: "deleted", value: true },
							])
						).map((benefit) => benefit.id);
			const { rows: links, hasMore } = await cursorPage(
				"product_benefits",
				[
					{ field: "product_id", value: productId },
					...(deletedBenefitIds.length === 0
						? []
						: [
								{
									field: "benefit_id",
									value: deletedBenefitIds,
									operator: "not_in" as const,
								},
							]),
				],
				{
					limit,
					startingAfter: await linkCursor("starting_after", starting_after),
					endingBefore: await linkCursor("ending_before", ending_before),
				},
			);
			const benefits =
				links.length === 0
					? []
					: await findMany("benefits", [
							{
								field: "id",
								value: links.map((link) => link.benefit_id),
								operator: "in",
							},
							{ field: "deleted", value: false },
						]);
			const benefitsById = new Map(
				benefits.map((benefit) => [benefit.id, benefit]),
			);
			const data: ProductBenefitResponse[] = links.flatMap((link) => {
				const benefit = benefitsById.get(link.benefit_id);
				return benefit
					? [
							{
								object: "product_benefit" as const,
								product_id: addPrefix("products", link.product_id),
								benefit_id: addPrefix("benefits", link.benefit_id),
								benefit: benefitResponse(benefit),
								created_at: Math.floor(link.created_at.getTime() / 1000),
							},
						]
					: [];
			});
			return {
				object: "list" as const,
				data,
				has_more: hasMore,
			};
		},

		findBenefitsForProducts: async (productIds) => {
			if (productIds.length === 0) return [];
			const links = await findMany("product_benefits", [
				{ field: "product_id", value: productIds, operator: "in" },
			]);
			const benefitIds = [...new Set(links.map((link) => link.benefit_id))];
			if (benefitIds.length === 0) return [];
			const rows = new Map(
				(
					await findMany(
						"benefits",
						[
							{ field: "id", value: benefitIds, operator: "in" },
							{ field: "deleted", value: false },
							{ field: "active", value: true },
						],
						{ limit: benefitIds.length },
					)
				).map((benefit) => [benefit.id, benefit]),
			);
			return benefitIds.flatMap((id) => {
				const benefit = rows.get(id);
				return benefit ? [benefitResponse(benefit)] : [];
			});
		},

		findCarriedBenefitIds: async (subscriptionId) => {
			const items = await findMany("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);
			if (items.length === 0) return [];
			const prices = await findMany("prices", [
				{
					field: "id",
					value: [...new Set(items.map((item) => item.price_id))],
					operator: "in",
				},
			]);
			if (prices.length === 0) return [];
			const links = await findMany("product_benefits", [
				{
					field: "product_id",
					value: [...new Set(prices.map((price) => price.product_id))],
					operator: "in",
				},
			]);
			if (links.length === 0) return [];
			const benefits = await findMany("benefits", [
				{
					field: "id",
					value: [...new Set(links.map((link) => link.benefit_id))],
					operator: "in",
				},
				{ field: "deleted", value: false },
			]);
			return benefits.map((benefit) => addPrefix("benefits", benefit.id));
		},

		findSeatBenefits: async (subscriptionId, seatId) => {
			const items = await findAll("subscription_items", [
				{ field: "subscription_id", value: subscriptionId },
				{ field: "ended_at", value: null },
			]);
			if (items.length === 0) return [];
			const seats = (
				await findAll(
					"subscription_seats",
					[
						{
							field: "subscription_item_id",
							value: items.map((item) => item.id),
							operator: "in",
						},
						{ field: "status", value: "ASSIGNED" },
						...(seatId ? [{ field: "id", value: seatId }] : []),
					],
					seatId ? { lock: "update" } : undefined,
				)
			).filter((seat) => seat.customer_id !== null);
			if (seats.length === 0) return [];
			const priceByItem = new Map(
				items.map((item) => [item.id, item.price_id]),
			);
			const prices = await findAll("prices", [
				{
					field: "id",
					value: [
						...new Set(
							seats.map((seat) => priceByItem.get(seat.subscription_item_id)!),
						),
					],
					operator: "in",
				},
			]);
			const productByPrice = new Map(
				prices.map((price) => [price.id, price.product_id]),
			);
			const links = await findAll("product_benefits", [
				{
					field: "product_id",
					value: [...new Set(prices.map((price) => price.product_id))],
					operator: "in",
				},
			]);
			const benefits =
				links.length === 0
					? []
					: await findAll("benefits", [
							{
								field: "id",
								value: [...new Set(links.map((link) => link.benefit_id))],
								operator: "in",
							},
							{ field: "deleted", value: false },
						]);
			const benefitById = new Map(
				benefits.map((benefit) => [benefit.id, benefitResponse(benefit)]),
			);
			return seats.map((seat) => {
				const productId = productByPrice.get(
					priceByItem.get(seat.subscription_item_id)!,
				);
				return {
					seat_id: addPrefix("subscription_seats", seat.id),
					customer_id: addPrefix("customers", seat.customer_id!),
					benefits: links.flatMap((link) => {
						const benefit =
							link.product_id === productId
								? benefitById.get(link.benefit_id)
								: undefined;
						return benefit ? [benefit] : [];
					}),
				};
			});
		},

		shareLockLiveBenefit: async (benefitId) => {
			const rows = await findMany(
				"benefits",
				[
					{ field: "id", value: benefitId },
					{ field: "deleted", value: false },
				],
				{ limit: 1, lock: "share" },
			);
			return rows.length > 0;
		},

		findBenefitGrantById: async (grantId) => {
			const result = await findOne("benefit_grants", [
				{ field: "id", value: grantId },
			]);
			return result ? benefitGrantResponse(result) : null;
		},

		listBenefitGrants: async (limit, starting_after, ending_before, where) => {
			const filters: Where[] = [];
			if (where?.benefit_id)
				filters.push({ field: "benefit_id", value: where.benefit_id });
			if (where?.customer_id)
				filters.push({ field: "customer_id", value: where.customer_id });
			if (where?.subscription_id)
				filters.push({
					field: "subscription_id",
					value: where.subscription_id,
				});
			if (where?.status) filters.push({ field: "status", value: where.status });
			const { rows: results, hasMore } = await cursorPage(
				"benefit_grants",
				filters,
				{
					limit,
					startingAfter: starting_after,
					endingBefore: ending_before,
				},
			);

			return {
				object: "list" as const,
				data: results.map(benefitGrantResponse),
				has_more: hasMore,
			} satisfies AdapterList<BenefitGrantListResponse>;
		},

		findBenefitGrantByScope: async (
			benefitId,
			customerId,
			subscriptionId,
			paymentIntentId,
		) => {
			const filters: Where[] = [
				{ field: "benefit_id", value: benefitId },
				{ field: "customer_id", value: customerId },
			];
			if (subscriptionId) {
				filters.push({ field: "subscription_id", value: subscriptionId });
				filters.push({ field: "subscription_seat_id", value: null });
			} else {
				filters.push({ field: "subscription_id", value: null });
				if (paymentIntentId !== undefined) {
					filters.push({ field: "payment_intent_id", value: paymentIntentId });
				}
			}
			const result = await findOne("benefit_grants", filters);
			return result ? benefitGrantResponse(result) : null;
		},

		findSeatBenefitGrant: async (benefitId, seatId) => {
			const result = await findOne("benefit_grants", [
				{ field: "benefit_id", value: benefitId },
				{ field: "subscription_seat_id", value: seatId },
			]);
			return result ? benefitGrantResponse(result) : null;
		},

		findBenefitGrantsByPaymentIntent: async (paymentIntentId) => {
			const results = await findMany("benefit_grants", [
				{ field: "payment_intent_id", value: paymentIntentId },
			]);
			return results.map(benefitGrantResponse);
		},

		createBenefitGrant: async (grant) => {
			const timestamps = createTimestampPair();
			const result = await create("benefit_grants", {
				benefit_id: grant.benefit_id,
				customer_id: grant.customer_id,
				subscription_id: grant.subscription_id ?? null,
				payment_intent_id: grant.payment_intent_id ?? null,
				subscription_seat_id: grant.subscription_seat_id ?? null,
				status: "PENDING",
				properties: grant.properties ?? {},
				metadata: grant.metadata ?? null,
				...timestamps,
			});
			return benefitGrantResponse(result);
		},

		updateBenefitGrantStatusIfCurrent: async (
			grantId,
			currentStatuses,
			data,
		) => {
			const result = await update(
				"benefit_grants",
				[
					{ field: "id", value: grantId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				data,
			);
			return result ? benefitGrantResponse(result) : null;
		},

		findBenefitGrantsDueForExpiry: async (before, limit) =>
			(
				await findMany(
					"benefit_grants",
					[
						{ field: "status", value: "GRANTED" },
						{ field: "expires_at", value: before, operator: "lte" },
					],
					{ limit, sortBy: { field: "expires_at", direction: "asc" } },
				)
			).map(benefitGrantResponse),

		findGrantedBenefitGrantsForScope: async (customerId, subscriptionId) => {
			const results = await findMany("benefit_grants", [
				{ field: "customer_id", value: customerId },
				{ field: "subscription_id", value: subscriptionId },
				{ field: "subscription_seat_id", value: null },
				{ field: "status", value: "GRANTED" },
			]);
			return results.map(benefitGrantResponse);
		},

		findGrantedSeatBenefitGrants: async (subscriptionId) =>
			(
				await findAll("benefit_grants", [
					{ field: "subscription_id", value: subscriptionId },
					{ field: "status", value: "GRANTED" },
				])
			)
				.filter((grant) => grant.subscription_seat_id !== null)
				.map(benefitGrantResponse),

		findGrantedBenefitGrantsByCustomer: async (customerId) => {
			const results = await findAll("benefit_grants", [
				{ field: "customer_id", value: customerId },
				{ field: "status", value: "GRANTED" },
			]);
			return results.map(benefitGrantResponse);
		},

		createBenefitFulfillment: async (input) => {
			const timestamps = createTimestampPair();
			const result = await create("benefit_fulfillments", {
				benefit_grant_id: input.benefit_grant_id,
				provider: input.provider,
				status: input.status ?? "PENDING",
				external_ref: input.external_ref ?? null,
				attempts: 0,
				last_error: null,
				delivered_at:
					input.status === "DELIVERED" ? timestamps.updated_at : null,
				metadata: input.metadata ?? null,
				...timestamps,
			});
			return benefitFulfillmentResponse(result);
		},

		findBenefitFulfillmentByGrantAndProvider: async (grantId, provider) => {
			const result = await findOne("benefit_fulfillments", [
				{ field: "benefit_grant_id", value: grantId },
				{ field: "provider", value: provider },
			]);
			return result ? benefitFulfillmentResponse(result) : null;
		},

		findBenefitFulfillmentsByGrant: async (grantId) => {
			const results = await findMany("benefit_fulfillments", [
				{ field: "benefit_grant_id", value: grantId },
			]);
			return results.map(benefitFulfillmentResponse);
		},

		findBenefitFulfillmentsByCustomer: async (customerId) => {
			const grants = await findMany("benefit_grants", [
				{ field: "customer_id", value: customerId },
			]);
			if (grants.length === 0) return [];
			const results = await findMany("benefit_fulfillments", [
				{
					field: "benefit_grant_id",
					value: grants.map((grant) => grant.id),
					operator: "in",
				},
			]);
			return results.map(benefitFulfillmentResponse);
		},

		findBenefitFulfillmentsByGrants: async (grantIds) => {
			if (grantIds.length === 0) return [];
			const results = await findAll("benefit_fulfillments", [
				{ field: "benefit_grant_id", value: grantIds, operator: "in" },
			]);
			return results.map(benefitFulfillmentResponse);
		},

		findStalePendingBenefitFulfillments: async (staleBefore, limit) => {
			const results = await findMany(
				"benefit_fulfillments",
				[
					{ field: "status", value: BenefitFulfillmentStatus.PENDING },
					{ field: "updated_at", value: staleBefore, operator: "lte" },
				],
				{
					limit,
					sortBy: { field: "updated_at", direction: "asc" },
				},
			);
			return results.map(benefitFulfillmentResponse);
		},

		findStaleRetriableFailedBenefitFulfillments: async (
			staleBefore,
			maxAttempts,
			limit,
		) => {
			const results = await findMany(
				"benefit_fulfillments",
				[
					{ field: "status", value: BenefitFulfillmentStatus.FAILED },
					{ field: "attempts", value: maxAttempts, operator: "lt" },
					{ field: "updated_at", value: staleBefore, operator: "lte" },
				],
				{
					limit,
					sortBy: { field: "updated_at", direction: "asc" },
				},
			);
			return results.map(benefitFulfillmentResponse);
		},

		updateBenefitFulfillmentStatusIfCurrent: async (
			fulfillmentId,
			currentStatuses,
			patch,
			expectedAttempts,
		) => {
			const data: Partial<DbBenefitFulfillmentInsert> = {
				status: patch.status,
			};
			if (patch.status === "DELIVERED" && !patch.metadata?.revocation_result)
				data.delivered_at = realClock.now();
			if (patch.status === "PENDING" && patch.external_ref === null)
				data.delivered_at = null;
			if (patch.external_ref !== undefined)
				data.external_ref = patch.external_ref;
			if (patch.attempts !== undefined) data.attempts = patch.attempts;
			if (patch.last_error !== undefined) data.last_error = patch.last_error;
			if (patch.metadata !== undefined) data.metadata = patch.metadata;
			const result = await update(
				"benefit_fulfillments",
				[
					...(expectedAttempts === undefined
						? []
						: [{ field: "attempts" as const, value: expectedAttempts }]),
					{ field: "id", value: fulfillmentId },
					{ field: "status", value: currentStatuses, operator: "in" },
				],
				data,
			);
			return result ? benefitFulfillmentResponse(result) : null;
		},

		upsertBenefitOauthLink: async (input) => {
			const mutableFields = {
				external_id: input.external_id,
				external_username: input.external_username ?? null,
				access_token: input.access_token ?? null,
				refresh_token: input.refresh_token ?? null,
				scopes: input.scopes ?? null,
				expires_at: input.expires_at ?? null,
				metadata: input.metadata ?? null,
			};
			const findExisting = () =>
				findOne("benefit_oauth_links", [
					{ field: "customer_id", value: input.customer_id },
					{ field: "provider", value: input.provider },
				]);
			const applyUpdate = async (id: string) => {
				const updated = await update(
					"benefit_oauth_links",
					[{ field: "id", value: id }],
					{ ...mutableFields, updated_at: realClock.now() },
				);
				if (!updated)
					throw new Error(`Benefit OAuth link ${id} vanished during upsert`);
				return benefitOauthLinkResponse(updated);
			};

			const existing = await findExisting();
			if (existing) return applyUpdate(existing.id);

			try {
				const timestamps = createTimestampPair();
				const result = await runInSavepoint(() =>
					create("benefit_oauth_links", {
						customer_id: input.customer_id,
						provider: input.provider,
						...mutableFields,
						...timestamps,
					}),
				);
				return benefitOauthLinkResponse(result);
			} catch (error) {
				if (isUniqueConstraintViolation(error)) {
					const raced = await findExisting();
					if (raced) return applyUpdate(raced.id);
				}
				throw error;
			}
		},

		findBenefitOauthLink: async (customerId, provider) => {
			const result = await findOne("benefit_oauth_links", [
				{ field: "customer_id", value: customerId },
				{ field: "provider", value: provider },
			]);
			return result ? benefitOauthLinkResponse(result) : null;
		},

		findBenefitOauthLinkProviders: async (customerId) => {
			const results = await findMany("benefit_oauth_links", [
				{ field: "customer_id", value: customerId },
			]);
			return results.map((link) => link.provider);
		},

		createBenefitFile: async (input) => {
			const timestamps = createTimestampPair();
			const result = await create("benefit_files", {
				benefit_id: input.benefit_id,
				storage_key: input.storage_key,
				filename: input.filename,
				size: input.size,
				content_type: input.content_type ?? null,
				checksum: input.checksum ?? null,
				metadata: input.metadata ?? null,
				...timestamps,
			});
			return benefitFileResponse(result);
		},

		findBenefitFilesByBenefit: async (benefitId) => {
			const results = await findMany("benefit_files", [
				{ field: "benefit_id", value: benefitId },
			]);
			return results.map(benefitFileResponse);
		},

		listBenefitFiles: async (
			benefitId,
			limit,
			starting_after,
			ending_before,
		) => {
			const { rows, hasMore } = await cursorPage(
				"benefit_files",
				[{ field: "benefit_id", value: benefitId }],
				{ limit, startingAfter: starting_after, endingBefore: ending_before },
			);
			return {
				object: "list" as const,
				data: rows.map(benefitFileResponse),
				has_more: hasMore,
			};
		},

		findBenefitFilesByBenefits: async (benefitIds) => {
			if (benefitIds.length === 0) return [];
			const results = await findAll("benefit_files", [
				{ field: "benefit_id", value: benefitIds, operator: "in" },
			]);
			return results.map(benefitFileResponse);
		},

		findBenefitFileById: async (benefitFileId) => {
			const result = await findOne("benefit_files", [
				{ field: "id", value: benefitFileId },
			]);
			return result
				? { ...benefitFileResponse(result), storage_key: result.storage_key }
				: null;
		},

		deleteBenefitFile: async (benefitFileId) => {
			const existing = await findOne("benefit_files", [
				{ field: "id", value: benefitFileId },
			]);
			if (!existing) return false;
			await remove("benefit_files", [{ field: "id", value: benefitFileId }]);
			return true;
		},
	};
};
