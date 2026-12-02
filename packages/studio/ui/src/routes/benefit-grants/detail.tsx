import { Card } from "@senly/ui/react/card";
import { getRouteApi } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

import type {
	BenefitFulfillmentStatus,
	BenefitGrantDetail,
	BenefitType,
} from "../../../../src/lanes/domain/contract";
import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import { CountCell } from "../../components/cells";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	AttentionBanner,
	KeyFacts,
	RecordLink,
	RawDataCard,
} from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonLayout } from "../../components/detail-page";
import { idColumn } from "../../components/domain-columns";
import {
	openInDatabaseMenuItem,
	useOpenInDatabaseAction,
} from "../../components/open-in-database";
import { EVENT_TABLE_COLUMNS } from "../../components/related-cards";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { RelatedPagedTable } from "../../components/related-table";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { formatMoney, shortId } from "../../lib/domain-format";
import { useBenefitGrant } from "../../lib/queries";
import { BenefitPropertiesList } from "../benefits/properties";
import {
	BENEFIT_DELIVERY_LABELS,
	BENEFIT_DELIVERY_TONES,
	BenefitDeliveryBadge,
	BenefitGrantStatusBadge,
	benefitTypeLabel,
	LicenseKeyStatusBadge,
} from "../benefits/state";
import { useDomainClient } from "../customers/client";
import { SubscriptionStatusBadge } from "../subscriptions/detail";
import { initialBenefitGrantsSearch } from "./search";

import "../domain.css";
import "./benefit-grants.css";

const route = getRouteApi("/benefit-grants/$id");

const SECTION = "Grants";

const TABLE = "benefit_grants";

const SKELETON: SkeletonLayout = {
	aside: [{ kind: "fields", title: "Details", count: 5 }],
	main: [
		{ kind: "fields", title: "Why it was granted", count: 2 },
		{ kind: "fields", title: "Properties at grant time", count: 2 },
		{ kind: "table", title: "Deliveries", rows: 1 },
		{ kind: "table", title: "Events", rows: 3 },
	],
};

const muted = <span className="domain-cell--muted">—</span>;

const statusLabel = (status: string): string =>
	`${status.charAt(0)}${status.slice(1).toLowerCase().replaceAll("_", " ")}`;

const GrantChain = ({
	chain,
}: {
	chain: BenefitGrantDetail["chain"];
}): ReactElement => (
	<Card className="domain-card">
		<h2 className="domain-card__title">Why it was granted</h2>
		<FieldGrid>
			<Field
				label="Triggered by"
				value={
					chain.subscription !== null ? (
						<span className="grant-chain__value">
							<RecordLink
								link={{
									to: "/subscriptions/$id",
									params: { id: chain.subscription.id },
								}}
								id={chain.subscription.id}
								prefix="Subscription"
							/>
							<SubscriptionStatusBadge status={chain.subscription.status} />
						</span>
					) : chain.paymentIntent !== null ? (
						<span className="grant-chain__value">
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
						</span>
					) : null
				}
			/>
			<Field
				label="Product"
				value={
					chain.product === null ? null : (
						<RecordLink
							link={{
								to: "/products/$id",
								params: { id: chain.product.id },
							}}
							id={chain.product.id}
							label={chain.product.name}
						/>
					)
				}
			/>
		</FieldGrid>
	</Card>
);

type FulfillmentRow = RelatedRow<"benefit-grants.fulfillments">;
type LicenseKeyRow = RelatedRow<"benefit-grants.license-keys">;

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

const FULFILLMENT_FILTER_LABELS = { status: BENEFIT_DELIVERY_LABELS };

const FULFILLMENT_COLUMNS: ReadonlyArray<RelatedColumn<FulfillmentRow>> =
	withSortKeys<FulfillmentRow>(
		[
			{ ...idColumn((row: FulfillmentRow) => row.id), required: true },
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
				cell: (row) => <CountCell value={row.attempts} />,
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
			{
				id: "created",
				header: "Created",
				kind: "datetime",
				priority: 3,
				hiddenByDefault: true,
				cell: (row) => <TimeCell iso={row.createdAt} />,
			},
		],
		{ status: "status", attempts: "attempts", created: "created" },
	);

const LICENSE_KEY_COLUMNS: ReadonlyArray<RelatedColumn<LicenseKeyRow>> =
	withIdColumn(
		withSortKeys<LicenseKeyRow>(
			[
				{
					id: "key",
					header: "Key",
					kind: "id",
					priority: 1,
					required: true,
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
			],
			{ status: "status", created: "created" },
		),
		(row) => row.id,
	);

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
				notFound="unknown_benefit_grant"
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (detail.data === undefined) {
		return <DetailSkeleton back={back} cards={SKELETON} />;
	}

	const { grant, fulfillments, licenseKeys, chain } = detail.data;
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

	return (
		<DetailPage
			title={`${grant.benefitName} · ${customerLabel}`}
			section={SECTION}
			header={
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
			}
			attention={
				grant.status === "FAILED" ? (
					<AttentionBanner title="Grant failed">
						<span className="benefit-grant__error">
							{grant.error === null || grant.error === ""
								? "No error recorded"
								: grant.error}
						</span>
					</AttentionBanner>
				) : null
			}
			aside={
				<>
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
				</>
			}
			main={
				<>
					<GrantChain chain={chain} />

					<Card className="domain-card">
						<h2 className="domain-card__title">Properties at grant time</h2>
						<BenefitPropertiesList
							type={grant.benefitType}
							properties={grant.properties}
						/>
					</Card>

					{delivered || fulfillments.length > 0 ? (
						<RelatedPagedTable
							relation="benefit-grants.fulfillments"
							parentId={grant.id}
							title="Deliveries"
							noun="deliveries"
							empty="No deliveries yet."
							filterLabels={FULFILLMENT_FILTER_LABELS}
							columns={FULFILLMENT_COLUMNS}
						/>
					) : null}

					{issuesKeys || licenseKeys.length > 0 ? (
						<RelatedPagedTable
							relation="benefit-grants.license-keys"
							parentId={grant.id}
							title="License keys"
							noun="license keys"
							columns={LICENSE_KEY_COLUMNS}
						/>
					) : null}

					<RelatedPagedTable
						relation="benefit-grants.events"
						parentId={grant.id}
						title="Events"
						noun="events"
						columns={EVENT_TABLE_COLUMNS}
					/>

					<RawDataCard
						table={TABLE}
						id={grant.id}
						record={{ ...grant, fulfillments, licenseKeys }}
					/>
				</>
			}
		/>
	);
};
