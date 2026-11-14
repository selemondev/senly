import type {
	BenefitFulfillmentStatus,
	CustomerStateBenefit,
	CustomerStateGrant,
	CustomerStateLimit,
} from "../../../../src/lanes/domain/contract";
import { DomainLaneError } from "../../lib/domain-client";
import { explainDomainError } from "../../lib/domain-errors";
import { formatSize } from "../../lib/domain-format";

const COUNT = new Intl.NumberFormat("en-US");

export type LicenseKeyView = {
	id: string;
	displayKey: string;
	status: string;
	expiresAt: string | null;
};

export type DeliveryView = {
	grantId: string;
	status: BenefitFulfillmentStatus;
	linked: string;
};

export type CreditView = {
	key: string;
	remaining: string;
	expiresAt: string | null;
};

export type AccessView =
	| {
			kind: "credits";
			balance: string;
			meterSlug: string;
			credits: CreditView[];
	  }
	| { kind: "keys"; keys: LicenseKeyView[] }
	| { kind: "files"; count: string; size: string }
	| { kind: "deliveries"; deliveries: DeliveryView[] }
	| { kind: "flag"; flag: string }
	| { kind: "limit"; limit: string; key: string; overridden: boolean }
	| { kind: "none" };

export const creditsBalance = (available: number): string =>
	`${COUNT.format(available)} left`;

export const fileCountLabel = (count: number): string =>
	count === 1 ? "1 file" : `${COUNT.format(count)} files`;

export const accountLinkLabel = (linked: boolean): string =>
	linked ? "Account linked" : "Account not linked";

export const accessView = (
	benefit: CustomerStateBenefit,
	limits: ReadonlyArray<CustomerStateLimit> = [],
): AccessView => {
	switch (benefit.type) {
		case "CREDITS":
			return {
				kind: "credits",
				balance: creditsBalance(benefit.available),
				meterSlug: benefit.meterSlug,
				credits: benefit.credits.map((credit, index) => ({
					key: `${credit.grantId}:${index}`,
					remaining: creditsBalance(credit.remaining),
					expiresAt: credit.expiresAt,
				})),
			};
		case "LICENSE_KEYS":
			return {
				kind: "keys",
				keys: benefit.licenseKeys.map((key) => ({
					id: key.id,
					displayKey: key.displayKey,
					status: key.status,
					expiresAt: key.expiresAt,
				})),
			};
		case "FILE_DOWNLOADS":
			return {
				kind: "files",
				count: fileCountLabel(benefit.files.length),
				size: formatSize(
					benefit.files.reduce((total, file) => total + file.size, 0),
				),
			};
		case "DISCORD":
		case "GITHUB_REPOSITORY":
		case "SLACK_CONNECT":
			return {
				kind: "deliveries",
				deliveries: benefit.deliveries.map((delivery) => ({
					grantId: delivery.grantId,
					status: delivery.status,
					linked: accountLinkLabel(delivery.linked),
				})),
			};
		case "FEATURE_FLAG":
			return { kind: "flag", flag: benefit.flag };
		case "LIMIT": {
			const enforced = limits.find((entry) => entry.key === benefit.key);
			return {
				kind: "limit",
				limit: COUNT.format(enforced?.limit ?? benefit.limit),
				key: benefit.key,
				overridden: enforced?.source.kind === "override",
			};
		}
		case "CUSTOM":
			return { kind: "none" };
	}
};

export type OverrideLimitView = {
	overrideId: string;
	subscriptionId: string;
	key: string;
	limit: string;
};

export const overrideOnlyLimits = (
	benefits: ReadonlyArray<CustomerStateBenefit>,
	limits: ReadonlyArray<CustomerStateLimit>,
): OverrideLimitView[] => {
	const benefitKeys = new Set(
		benefits.flatMap((benefit) =>
			benefit.type === "LIMIT" ? [benefit.key] : [],
		),
	);
	return limits.flatMap((entry) =>
		entry.source.kind === "override" && !benefitKeys.has(entry.key)
			? [
					{
						overrideId: entry.source.overrideId,
						subscriptionId: entry.source.subscriptionId,
						key: entry.key,
						limit: COUNT.format(entry.limit),
					},
				]
			: [],
	);
};

const instant = (iso: string): number => {
	const at = Date.parse(iso);
	return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
};

export const newestGrant = (
	grants: ReadonlyArray<CustomerStateGrant>,
): CustomerStateGrant | null =>
	grants.reduce<CustomerStateGrant | null>(
		(newest, grant) =>
			newest === null || instant(grant.grantedAt) > instant(newest.grantedAt)
				? grant
				: newest,
		null,
	);

export const otherGrantsLabel = (total: number): string | null => {
	const others = total - 1;
	if (others <= 0) return null;
	return others === 1
		? "+1 more grant"
		: `+${COUNT.format(others)} more grants`;
};

export type SourceView =
	| {
			kind: "subscription";
			id: string;
			periodLabel: "Renews" | "Ends";
			periodEnd: string;
	  }
	| { kind: "payment"; id: string }
	| { kind: "manual"; expiresAt: string | null };

export const sourceView = (grant: CustomerStateGrant): SourceView => {
	const { source } = grant;
	switch (source.kind) {
		case "subscription":
			return {
				kind: "subscription",
				id: source.subscriptionId,
				periodLabel: source.cancelAtPeriodEnd ? "Ends" : "Renews",
				periodEnd: source.currentPeriodEnd,
			};
		case "payment":
			return { kind: "payment", id: source.paymentIntentId };
		case "manual":
			return { kind: "manual", expiresAt: source.expiresAt };
	}
};

export const stateUnavailableNote = (error: Error): string | null =>
	error instanceof DomainLaneError &&
	error.code === "customer_state_unavailable"
		? explainDomainError(error).body
		: null;
