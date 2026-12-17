import type {
	CustomerState,
	CustomerStateBenefit,
	CustomerStateGrant,
	CustomerStateGrantProperties,
	CustomerStateJsonValue,
} from "@senly/shared";
import * as z from "zod";

import { type LimitGrant, mergeLimits } from "@/core/benefits/limits";
import { runWithClock } from "@/core/context/clock";
import type { BenefitGrantResponse, BenefitResponse } from "@/core/schemas";
import { ENTITLED_SUBSCRIPTION_STATUSES } from "@/core/subscriptions/lifecycle";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { InternalAdapter } from "@/core/types/context";

type SubscriptionSource = Extract<
	CustomerStateGrant["source"],
	{ kind: "subscription" }
>;
type LiveSubscriptionStatus = SubscriptionSource["status"];

const isLiveSubscriptionStatus = (
	status: string,
): status is LiveSubscriptionStatus =>
	ENTITLED_SUBSCRIPTION_STATUSES.has(status);

type LiveGrant = {
	grant: BenefitGrantResponse;
	benefit: BenefitResponse;
	state: CustomerStateGrant;
};

const customerStateJsonValueSchema: z.ZodType<CustomerStateJsonValue> = z.lazy(
	() =>
		z.union([
			z.string(),
			z.number(),
			z.boolean(),
			z.null(),
			z.array(customerStateJsonValueSchema),
			z.record(z.string(), customerStateJsonValueSchema),
		]),
);

const toCustomerStateGrantProperties = (
	properties: BenefitGrantResponse["properties"],
): CustomerStateGrantProperties => {
	const result: CustomerStateGrantProperties = {};
	for (const [key, value] of Object.entries(properties)) {
		const parsed = customerStateJsonValueSchema.safeParse(value);
		if (parsed.success) {
			result[key] = parsed.data;
		}
	}
	return result;
};

const stringProperty = (
	properties: BenefitResponse["properties"],
	key: string,
): string | null => {
	const parsed = z.string().safeParse(properties[key]);
	return parsed.success ? parsed.data : null;
};

const numberProperty = (
	properties: BenefitResponse["properties"],
	key: string,
): number => {
	const parsed = z.number().safeParse(properties[key]);
	return parsed.success ? parsed.data : 0;
};

const newestGrant = (grants: [LiveGrant, ...LiveGrant[]]): LiveGrant => {
	let newest = grants[0];
	for (const grant of grants) {
		if (grant.state.granted_at > newest.state.granted_at) newest = grant;
	}
	return newest;
};

const groupBy = <T>(
	items: T[],
	key: (item: T) => string,
): Map<string, [T, ...T[]]> => {
	const groups = new Map<string, [T, ...T[]]>();
	for (const item of items) {
		const group = groups.get(key(item));
		if (group) group.push(item);
		else groups.set(key(item), [item]);
	}
	return groups;
};

const byCreatedThenId = (
	a: { created_at: number; id: string },
	b: { created_at: number; id: string },
) => a.created_at - b.created_at || a.id.localeCompare(b.id);

export const buildCustomerState = async (
	internalAdapter: InternalAdapter,
	customerId: string,
): Promise<CustomerState | null> => {
	const version = await internalAdapter.findCustomerStateVersion(customerId);
	if (version === null) return null;
	const customer = await internalAdapter.findCustomerById(customerId);
	if (!customer) return null;
	const clock = await resolveRowClock(
		internalAdapter,
		customer.test_clock_id ?? null,
	);
	const now = clock.now();

	const granted = await internalAdapter.findGrantedBenefitGrantsByCustomer(
		customer.id,
	);
	const overrides = await internalAdapter.findEntitlementOverridesByCustomer(
		customer.id,
	);
	const counts = new Map(
		(await internalAdapter.findLimitUsageByCustomer(customer.id)).map(
			(entry) => [entry.key, entry.used],
		),
	);
	const benefits = await internalAdapter.findBenefitsByIds([
		...new Set(granted.map((grant) => grant.benefit_id)),
	]);
	const subscriptions = await internalAdapter.findSubscriptionPeriodsByIds([
		...new Set([
			...granted.flatMap((grant) =>
				grant.subscription_id ? [grant.subscription_id] : [],
			),
			...overrides.map((entry) => entry.subscription_id),
		]),
	]);
	const benefitById = new Map(benefits.map((benefit) => [benefit.id, benefit]));
	const subscriptionById = new Map(
		subscriptions.map((subscription) => [subscription.id, subscription]),
	);

	const live: LiveGrant[] = [];
	for (const grant of granted) {
		if (grant.expires_at !== null && grant.expires_at * 1000 <= now.getTime())
			continue;
		const benefit = benefitById.get(grant.benefit_id);
		if (!benefit) continue;
		let source: CustomerStateGrant["source"];
		if (grant.subscription_id) {
			const subscription = subscriptionById.get(grant.subscription_id);
			if (!subscription || !isLiveSubscriptionStatus(subscription.status))
				continue;
			source = {
				kind: "subscription",
				subscription_id: subscription.id,
				status: subscription.status,
				current_period_end: subscription.current_period_end,
				cancel_at_period_end: subscription.cancel_at_period_end,
			};
		} else if (grant.payment_intent_id) {
			source = { kind: "payment", payment_intent_id: grant.payment_intent_id };
		} else {
			source = { kind: "manual", expires_at: grant.expires_at };
		}
		live.push({
			grant,
			benefit,
			state: {
				id: grant.id,
				granted_at: grant.granted_at ?? grant.created_at,
				properties: toCustomerStateGrantProperties(grant.properties),
				source,
			},
		});
	}
	live.sort(
		(a, b) =>
			a.state.granted_at - b.state.granted_at ||
			a.grant.id.localeCompare(b.grant.id),
	);

	const liveOfType = (...types: BenefitResponse["type"][]) =>
		live.filter((entry) => types.includes(entry.benefit.type));
	const keyGrants = liveOfType("LICENSE_KEYS");
	const fileGrants = liveOfType("FILE_DOWNLOADS");
	const deliveryGrants = liveOfType(
		"DISCORD",
		"GITHUB_REPOSITORY",
		"SLACK_CONNECT",
	);
	const creditGrants = liveOfType("CREDITS");

	const licenseKeys = await internalAdapter.findLicenseKeysByGrants(
		keyGrants.map((entry) => entry.grant.id),
	);
	const files = await internalAdapter.findBenefitFilesByBenefits([
		...new Set(fileGrants.map((entry) => entry.benefit.id)),
	]);
	const fulfillments = await internalAdapter.findBenefitFulfillmentsByGrants(
		deliveryGrants.map((entry) => entry.grant.id),
	);
	const linkedProviders: ReadonlySet<string> = new Set(
		deliveryGrants.some((entry) => entry.benefit.type !== "SLACK_CONNECT")
			? await internalAdapter.findBenefitOauthLinkProviders(customer.id)
			: [],
	);

	const grantsByBenefit = groupBy(live, (entry) => entry.benefit.id);
	const meterSlugByBenefit = new Map<string, string>();
	for (const [benefitId, grants] of groupBy(
		creditGrants,
		(entry) => entry.benefit.id,
	)) {
		const newest = newestGrant(grants);
		meterSlugByBenefit.set(
			benefitId,
			stringProperty(newest.grant.properties, "meter_slug") ??
				stringProperty(newest.benefit.properties, "meter_slug") ??
				"",
		);
	}
	const meters = await internalAdapter.findMetersBySlugs([
		...new Set([...meterSlugByBenefit.values()].filter(Boolean)),
	]);
	const balances = await internalAdapter.findMeterCreditBalances(
		customer.id,
		meters.map((meter) => meter.id),
		now,
	);
	const meterIdBySlug = new Map(meters.map((meter) => [meter.slug, meter.id]));
	const availableByMeterId = new Map(
		balances.map((balance) => [balance.meter_id, balance.available]),
	);
	const creditsByGrant = groupBy(
		await internalAdapter.findMeterCreditsByGrants(
			creditGrants.map((entry) => entry.grant.id),
			now,
		),
		(credit) => credit.grant_id,
	);

	const keysByGrant = groupBy(
		[...licenseKeys].sort(byCreatedThenId),
		(key) => key.benefit_grant_id,
	);
	const filesByBenefit = groupBy(
		[...files].sort(byCreatedThenId),
		(file) => file.benefit_id,
	);
	const fulfillmentByGrant = new Map(
		fulfillments.map((fulfillment) => [
			`${fulfillment.benefit_grant_id}:${fulfillment.provider}`,
			fulfillment,
		]),
	);

	const limitGrants: LimitGrant[] = [];
	const entries: CustomerStateBenefit[] = [];
	for (const grants of grantsByBenefit.values()) {
		const benefit = grants[0].benefit;
		const base = {
			benefit_id: benefit.id,
			slug: benefit.slug,
			name: benefit.name,
			grants: grants.map((entry) => entry.state),
		};
		switch (benefit.type) {
			case "CUSTOM":
				entries.push({ ...base, type: "CUSTOM" });
				break;
			case "FEATURE_FLAG":
				entries.push({
					...base,
					type: "FEATURE_FLAG",
					flag: stringProperty(benefit.properties, "flag") ?? "",
				});
				break;
			case "CREDITS": {
				const units = numberProperty(
					newestGrant(grants).grant.properties,
					"units",
				);
				const meterSlug = meterSlugByBenefit.get(benefit.id) ?? "";
				const meterId = meterIdBySlug.get(meterSlug);
				entries.push({
					...base,
					type: "CREDITS",
					meter_slug: meterSlug,
					units,
					available: meterId ? (availableByMeterId.get(meterId) ?? 0) : 0,
					credits: grants.flatMap((entry) =>
						(creditsByGrant.get(entry.grant.id) ?? []).map((credit) => ({
							grant_id: entry.grant.id,
							remaining: credit.remaining,
							expires_at: credit.expires_at
								? Math.floor(credit.expires_at.getTime() / 1000)
								: null,
						})),
					),
				});
				break;
			}
			case "LICENSE_KEYS":
				entries.push({
					...base,
					type: "LICENSE_KEYS",
					license_keys: grants.flatMap((entry) =>
						(keysByGrant.get(entry.grant.id) ?? []).map((key) => ({
							id: key.id,
							grant_id: entry.grant.id,
							display_key: key.display_key,
							status: key.status,
							expires_at: key.expires_at,
						})),
					),
				});
				break;
			case "FILE_DOWNLOADS":
				entries.push({
					...base,
					type: "FILE_DOWNLOADS",
					files: (filesByBenefit.get(benefit.id) ?? []).map((file) => ({
						id: file.id,
						filename: file.filename,
						size: file.size,
					})),
				});
				break;
			case "DISCORD":
			case "GITHUB_REPOSITORY":
			case "SLACK_CONNECT": {
				const type = benefit.type;
				entries.push({
					...base,
					type,
					fulfillments: grants.map((entry) => ({
						grant_id: entry.grant.id,
						status:
							fulfillmentByGrant.get(`${entry.grant.id}:${type}`)?.status ??
							"PENDING",
						linked: type === "SLACK_CONNECT" || linkedProviders.has(type),
					})),
				});
				break;
			}
			case "LIMIT": {
				const key = stringProperty(benefit.properties, "key") ?? "";
				const limit = numberProperty(benefit.properties, "limit");
				entries.push({ ...base, type: "LIMIT", key, limit });
				for (const entry of grants) {
					limitGrants.push({
						key,
						limit,
						benefit_id: benefit.id,
						subscription_id:
							entry.state.source.kind === "subscription"
								? entry.state.source.subscription_id
								: null,
					});
				}
				break;
			}
		}
	}

	const liveOverrides = overrides.flatMap((entry) => {
		const subscription = subscriptionById.get(entry.subscription_id);
		return subscription && isLiveSubscriptionStatus(subscription.status)
			? [
					{
						key: entry.key,
						limit: entry.limit,
						subscription_id: entry.subscription_id,
						override_id: entry.id,
					},
				]
			: [];
	});

	return {
		object: "customer_state",
		customer_id: customer.id,
		version,
		generated_at: Math.floor(now.getTime() / 1000),
		benefits: entries,
		limits: mergeLimits(
			limitGrants.filter((entry) => entry.key !== ""),
			liveOverrides,
			counts,
		),
		usage_limits: await runWithClock(clock, () =>
			internalAdapter.findUsageLimits(customer.id),
		),
	};
};
