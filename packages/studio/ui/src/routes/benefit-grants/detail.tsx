import { Card } from "@senly/ui/card";
import { getRouteApi } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

import type {
	BenefitFulfillmentStatus,
	BenefitGrantDetail,
	BenefitType,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import { timeValue } from "../../components/detail-fields";
import {
	ActivityCard,
	AttentionBanner,
	KeyFacts,
	RecordLink,
	RawDataCard,
	RelatedRecords,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import { idColumn } from "../../components/domain-columns";
import type { DomainColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { eventActivityRow } from "../../lib/detail-activity";
import { physicalId } from "../../lib/detail-copy";
import { formatListDate, formatMoney, shortId } from "../../lib/domain-format";
import { useBenefitGrant } from "../../lib/queries";
import { BenefitPropertiesList } from "../benefits/properties";
import {
	BENEFIT_DELIVERY_TONES,
	BenefitDeliveryBadge,
	BenefitGrantStatusBadge,
	benefitTypeLabel,
	LicenseKeyStatusBadge,
} from "../benefits/state";
import { useDomainClient } from "../customers/client";
import { initialEventsSearch } from "../events/search";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import { initialBenefitGrantsSearch } from "./search";

import "../domain.css";
import "./benefit-grants.css";

const route = getRouteApi("/benefit-grants/$id");

const SECTION = "Grants";

const TABLE = "benefit_grants";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 5 },
	{ kind: "fields", title: "Why it was granted", count: 3 },
	{ kind: "table", title: "Deliveries", rows: 1 },
	{ kind: "fields", title: "Properties at grant time", count: 2 },
	{ kind: "table", title: "Activity", rows: 3 },
];

const muted = <span className="domain-cell--muted">—</span>;

const statusLabel = (status: string): string =>
	`${status.charAt(0)}${status.slice(1).toLowerCase().replaceAll("_", " ")}`;

const GrantChain = ({
	grant,
	chain,
}: {
	grant: BenefitGrantDetail["grant"];
	chain: BenefitGrantDetail["chain"];
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">Why it was granted</h2>
		<ol className="grant-chain">
			<li className="grant-chain__step">
				<span className="grant-chain__label">Triggered by</span>
				<span className="grant-chain__value">
					{chain.subscription !== null ? (
						<>
							<RecordLink
								link={{
									to: "/subscriptions/$id",
									params: { id: chain.subscription.id },
								}}
								id={chain.subscription.id}
								prefix="Subscription"
							/>
							<SubscriptionStatusBadge status={chain.subscription.status} />
						</>
					) : chain.paymentIntent !== null ? (
						<>
							<RecordLink
								link={{
									to: "/payment-intents/$id",
									params: { id: chain.paymentIntent.id },
								}}
								id={chain.paymentIntent.id}
								prefix="Payment intent"
							/>
							<span>
								{formatMoney(
									chain.paymentIntent.amount,
									chain.paymentIntent.currency,
								)}{" "}
								· {statusLabel(chain.paymentIntent.status)}
							</span>
						</>
					) : (
						<span className="domain-cell--muted">
							No subscription or payment intent is recorded for this grant.
						</span>
					)}
				</span>
			</li>
			<li className="grant-chain__step">
				<span className="grant-chain__label">Product</span>
				<span className="grant-chain__value">
					{chain.product === null ? (
						<span className="domain-cell--muted">
							No product on that purchase includes this benefit now.
						</span>
					) : (
						<RecordLink
							link={{
								to: "/products/$id",
								params: { id: chain.product.id },
							}}
							id={chain.product.id}
							label={chain.product.name}
						/>
					)}
				</span>
			</li>
			<li className="grant-chain__step">
				<span className="grant-chain__label">Benefit</span>
				<span className="grant-chain__value">
					<RecordLink
						link={{
							to: "/benefits/$id",
							params: { id: grant.benefitId },
						}}
						id={grant.benefitId}
						label={grant.benefitName}
					/>
				</span>
			</li>
		</ol>
	</Card>
);

type Fulfillment = BenefitGrantDetail["fulfillments"][number];
type LicenseKey = BenefitGrantDetail["licenseKeys"][number];

const DELIVERED_TYPES: Record<BenefitType, boolean> = {
	CUSTOM: false,
	CREDITS: false,
	LICENSE_KEYS: false,
	FEATURE_FLAG: false,
	FILE_DOWNLOADS: false,
	DISCORD: true,
	GITHUB_REPOSITORY: true,
	SLACK_CONNECT: true,
	LIMIT: false,
};

const PROVIDER_LABELS = new Map([
	["DISCORD", "Discord"],
	["GITHUB_REPOSITORY", "GitHub"],
	["SLACK_CONNECT", "Slack"],
]);

const HEADER_DELIVERY_LABELS: Record<BenefitFulfillmentStatus, string> = {
	DELIVERED: "Delivered",
	PENDING: "Delivery pending",
	FAILED: "Delivery failed",
	REVOCATION_REQUIRED: "Remove access by hand",
};

const failedDeliveryNote = (row: Fulfillment): string => {
	const provider = PROVIDER_LABELS.get(row.provider) ?? row.provider;
	const attempts =
		row.attempts === 1 ? "1 attempt" : `${row.attempts} attempts`;
	const sentence = `${provider} delivery failed after ${attempts}`;
	return row.lastError === null || row.lastError === ""
		? `${sentence}.`
		: `${sentence}: ${row.lastError}`;
};

const FULFILLMENT_COLUMNS: ReadonlyArray<DomainColumn<Fulfillment>> = [
	idColumn((row) => row.id),
	{
		id: "provider",
		header: "Provider",
		kind: "text",
		priority: 1,
		cell: (row) => PROVIDER_LABELS.get(row.provider) ?? row.provider,
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) => <BenefitDeliveryBadge status={row.status} />,
	},
	{
		id: "attempts",
		header: "Attempts",
		kind: "count",
		priority: 2,
		cell: (row) => row.attempts,
	},
	{
		id: "lastError",
		header: "Last error",
		kind: "text",
		priority: 3,
		title: (row) => row.lastError ?? undefined,
		cell: (row) =>
			row.lastError === null ? (
				muted
			) : (
				<span className="benefit-grant__error">{row.lastError}</span>
			),
	},
	{
		id: "delivered",
		header: "Delivered",
		kind: "datetime",
		priority: 2,
		cell: (row) =>
			row.deliveredAt === null ? muted : <TimeCell iso={row.deliveredAt} />,
	},
];

const LICENSE_KEY_COLUMNS: ReadonlyArray<DomainColumn<LicenseKey>> = [
	{
		id: "key",
		header: "Key",
		kind: "id",
		priority: 1,
		cell: (row) => <span translate="no">{row.displayKey}</span>,
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (row) => <LicenseKeyStatusBadge status={row.status} />,
	},
	{
		id: "expires",
		header: "Expires",
		kind: "date",
		priority: 2,
		cell: (row) =>
			row.expiresAt === null ? (
				<span className="domain-cell--muted">Never</span>
			) : (
				<TimeCell iso={row.expiresAt} format="date" />
			),
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 2,
		cell: (row) => <TimeCell iso={row.createdAt} />,
	},
];

export const BenefitGrantDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useBenefitGrant(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	useOpenInDatabaseAction({
		table: TABLE,
		id,
		enabled: detail.error === null && detail.data !== undefined,
	});

	const back = (
		<DetailBackLink to="/benefit-grants" search={initialBenefitGrantsSearch}>
			{SECTION}
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<DetailError
				back={back}
				section={SECTION}
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { grant, fulfillments, licenseKeys, events, chain } = detail.data;
	const { customerId } = grant;
	const customerLabel = grant.customerName ?? shortId(customerId);
	const customerLink = (
		<RecordLink
			link={{ to: "/customers/$id", params: { id: customerId } }}
			id={customerId}
			label={grant.customerName}
		/>
	);
	const delivered = DELIVERED_TYPES[grant.benefitType];
	const issuesKeys = grant.benefitType === "LICENSE_KEYS";
	const failedDeliveries = fulfillments.filter(
		(row) => row.status === "FAILED",
	);
	const licenseKeysEmpty =
		grant.status === "FAILED" || grant.status === "REVOKED"
			? "No license key was issued for this grant."
			: "No license key has been issued for this grant yet.";

	return (
		<DetailPage
			title={`${grant.benefitName} · ${customerLabel}`}
			section={SECTION}
		>
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Benefit grant"
				title={grant.benefitName}
				status={
					<>
						<BenefitGrantStatusBadge status={grant.status} />
						{grant.fulfillmentStatus === null ? null : (
							<StatusBadge
								tone={BENEFIT_DELIVERY_TONES[grant.fulfillmentStatus]}
							>
								{HEADER_DELIVERY_LABELS[grant.fulfillmentStatus]}
							</StatusBadge>
						)}
					</>
				}
				statusReason={
					grant.status === "REVOKED"
						? {
								text: `Revoked ${formatListDate(grant.revokedAt)}. The customer no longer holds this benefit.`,
							}
						: null
				}
				meta={[<DetailStamp key="customer">{customerLink}</DetailStamp>]}
				createdAt={grant.createdAt}
				updatedAt={grant.updatedAt}
				id={grant.id}
				idSubject="grant ID"
				actions={
					<DetailActions
						menuLabel="More grant actions"
						menu={[openInDatabaseMenuItem({ table: TABLE, id: grant.id })]}
					/>
				}
			/>

			{grant.status === "FAILED" ? (
				<AttentionBanner title="The grant failed">
					<span className="benefit-grant__error">
						{grant.error === null || grant.error === ""
							? "No error message was recorded."
							: grant.error}
					</span>
				</AttentionBanner>
			) : null}

			<KeyFacts
				facts={[
					{
						label: "Benefit",
						value: (
							<RecordLink
								link={{
									to: "/benefits/$id",
									params: { id: grant.benefitId },
								}}
								id={grant.benefitId}
								label={grant.benefitName}
							/>
						),
					},
					{ label: "Type", value: benefitTypeLabel(grant.benefitType) },
					{ label: "Customer", value: customerLink },
					{ label: "Granted at", value: timeValue(grant.grantedAt) },
					{
						label: "Revoked",
						value: timeValue(grant.revokedAt),
						hideWhenNull: true,
					},
				]}
			/>

			<GrantChain grant={grant} chain={chain} />

			{delivered || fulfillments.length > 0 ? (
				<RelatedRecords
					title="Deliveries"
					columns={FULFILLMENT_COLUMNS}
					rows={fulfillments}
					summary={
						failedDeliveries.length === 0 ? undefined : (
							<span className="domain-detail__failure benefit-grant__error">
								{failedDeliveries.map(failedDeliveryNote).join(" ")}
							</span>
						)
					}
					empty="No delivery has started for this grant yet. Each attempt to hand the benefit to its provider appears here."
				/>
			) : null}

			{issuesKeys || licenseKeys.length > 0 ? (
				<RelatedRecords
					title="License keys"
					columns={LICENSE_KEY_COLUMNS}
					rows={licenseKeys}
					empty={licenseKeysEmpty}
				/>
			) : null}

			<Card className="domain-card">
				<h2 className="domain-card__title">Properties at grant time</h2>
				<p className="domain-related__summary">
					Copied from the benefit when this grant was created.
				</p>
				<BenefitPropertiesList
					type={grant.benefitType}
					properties={grant.properties}
				/>
			</Card>

			<ActivityCard
				record="grant"
				rows={events.map((event) => eventActivityRow(event))}
				viewAll={{
					link: {
						to: "/events",
						search: {
							...initialEventsSearch,
							objectType: "benefit_grant",
							objectId: physicalId(grant.id),
						},
					},
					subject: "timeline events",
				}}
			/>

			<RawDataCard
				table={TABLE}
				id={grant.id}
				record={{ ...grant, fulfillments, licenseKeys }}
			/>
		</DetailPage>
	);
};
