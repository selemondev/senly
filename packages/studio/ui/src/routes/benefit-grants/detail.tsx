import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import { Card } from "@senly/ui/card";
import { getRouteApi, Link } from "@tanstack/react-router";
import { CircleAlert } from "lucide-react";
import { useMemo, useRef } from "react";
import type { ReactElement } from "react";

import type {
	BenefitFulfillmentStatus,
	BenefitGrantDetail,
	BenefitType,
} from "../../../../src/lanes/domain/contract";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	CreatedStamp,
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
import { RelatedCard, TimelineCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { physicalId } from "../../lib/detail-copy";
import { shortId } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { useBenefitGrant } from "../../lib/queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { BenefitPropertiesList } from "../benefits/properties";
import {
	BENEFIT_DELIVERY_TONES,
	BenefitDeliveryBadge,
	BenefitGrantStatusBadge,
	benefitTypeLabel,
} from "../benefits/state";
import { useDomainClient } from "../customers/client";
import { encodeFilter, initialTableSearch } from "../database/search";
import type { TableSearch } from "../database/search";
import { initialEventsSearch } from "../events/search";
import { initialBenefitGrantsSearch } from "./search";

import "../domain.css";
import "./benefit-grants.css";

const route = getRouteApi("/benefit-grants/$id");

const SECTION = "Grants";

const TABLE = "benefit_grants";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "table", title: "Deliveries", rows: 1 },
	{ kind: "fields", title: "Properties", count: 2 },
	{ kind: "table", title: "Timeline", rows: 3 },
];

/** The explorer filtered to this one row, which stores the bare uuid. */
const databaseSearch = (id: string): TableSearch => ({
	...initialTableSearch("public"),
	filter: [
		encodeFilter({ column: "id", operator: "eq", value: physicalId(id) }),
	],
});

const muted = <span className="domain-cell--muted">—</span>;

type Fulfillment = BenefitGrantDetail["fulfillments"][number];
type LicenseKey = BenefitGrantDetail["licenseKeys"][number];

/** Only these types are delivered to an outside service; the rest take effect inside the app. */
const DELIVERED_TYPES: Record<BenefitType, boolean> = {
	CUSTOM: false,
	CREDITS: false,
	LICENSE_KEYS: false,
	FEATURE_FLAG: false,
	FILE_DOWNLOADS: false,
	DISCORD: true,
	GITHUB_REPOSITORY: true,
	SLACK_CONNECT: true,
};

const PROVIDER_LABELS: Record<string, string> = {
	DISCORD: "Discord",
	GITHUB_REPOSITORY: "GitHub",
	SLACK_CONNECT: "Slack",
};

/** The header sits beside the grant status badge, so its labels name the delivery. */
const HEADER_DELIVERY_LABELS: Record<BenefitFulfillmentStatus, string> = {
	DELIVERED: "Delivered",
	PENDING: "Delivery pending",
	FAILED: "Delivery failed",
};

const failedDeliveryNote = (row: Fulfillment): string => {
	const provider = PROVIDER_LABELS[row.provider] ?? row.provider;
	const attempts =
		row.attempts === 1 ? "1 attempt" : `${row.attempts} attempts`;
	const sentence = `${provider} delivery failed after ${attempts}`;
	return row.lastError === null || row.lastError === ""
		? `${sentence}.`
		: `${sentence}: ${row.lastError}`;
};

const LICENSE_KEY_STATUS: Record<string, { label: string; tone: StatusTone }> =
	{
		GRANTED: { label: "Granted", tone: "positive" },
		REVOKED: { label: "Revoked", tone: "neutral" },
		DISABLED: { label: "Disabled", tone: "neutral" },
	};

const FULFILLMENT_COLUMNS: ReadonlyArray<DomainColumn<Fulfillment>> = [
	idColumn((row) => row.id),
	{
		id: "provider",
		header: "Provider",
		kind: "text",
		priority: 1,
		cell: (row) => PROVIDER_LABELS[row.provider] ?? row.provider,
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
		// The row types the status as a string, so an unknown one shows as itself.
		cell: (row) => {
			const known = LICENSE_KEY_STATUS[row.status];
			return (
				<StatusBadge tone={known?.tone ?? "neutral"}>
					{known?.label ?? row.status}
				</StatusBadge>
			);
		},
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
	const navigate = route.useNavigate();
	const client = useDomainClient();
	const detail = useBenefitGrant(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	const loaded = detail.error === null && detail.data !== undefined;
	const actions = useMemo<StudioAction[]>(
		() =>
			loaded
				? [
						{
							id: "benefit-grant.database",
							label: "Open in database",
							group: "This page",
							keywords: ["table", "row", TABLE],
							run: () => {
								void navigate({
									to: "/database/$table",
									params: { table: TABLE },
									search: databaseSearch(id),
								});
							},
						},
					]
				: [],
		[loaded, navigate, id],
	);
	useRegisterActions(actions);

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

	const { grant, fulfillments, licenseKeys, events } = detail.data;
	const { customerId, subscriptionId, paymentIntentId } = grant;
	const customerLabel = grant.customerName ?? shortId(customerId);
	const customerLink = (
		<Link
			className="domain-field__link"
			to="/customers/$id"
			params={{ id: customerId }}
			title={
				grant.customerName === null
					? customerId
					: `${grant.customerName} · ${customerId}`
			}
		>
			{grant.customerName ?? <span translate="no">{shortId(customerId)}</span>}
		</Link>
	);
	const source =
		subscriptionId !== null ? (
			<Link
				className="domain-field__link"
				to="/subscriptions/$id"
				params={{ id: subscriptionId }}
				title={subscriptionId}
			>
				Subscription{" "}
				<span className="domain-row-link__id" translate="no">
					{shortId(subscriptionId)}
				</span>
			</Link>
		) : paymentIntentId !== null ? (
			<Link
				className="domain-field__link"
				to="/payment-intents/$id"
				params={{ id: paymentIntentId }}
				title={paymentIntentId}
			>
				Payment intent{" "}
				<span className="domain-row-link__id" translate="no">
					{shortId(paymentIntentId)}
				</span>
			</Link>
		) : null;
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
				meta={[
					<DetailStamp key="customer">{customerLink}</DetailStamp>,
					<CreatedStamp key="created" iso={grant.createdAt} />,
				]}
				id={grant.id}
				idLabel="Copy grant id"
				actions={
					<DetailActions
						menuLabel="More grant actions"
						menu={[
							{
								id: "database",
								label: "Open in database",
								render: (
									<Link
										to="/database/$table"
										params={{ table: TABLE }}
										search={databaseSearch(grant.id)}
									/>
								),
							},
						]}
					/>
				}
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Details</h2>
				{grant.status === "FAILED" ? (
					// A stored record, not a live event, so it is a note rather than an announced alert.
					<Alert variant="destructive" role="note">
						<CircleAlert aria-hidden="true" />
						<AlertTitle>The grant failed</AlertTitle>
						<AlertDescription className="benefit-grant__error">
							{grant.error === null || grant.error === ""
								? "No error message was recorded."
								: grant.error}
						</AlertDescription>
					</Alert>
				) : null}
				<FieldGrid>
					<Field
						label="Benefit"
						value={
							<Link
								className="domain-field__link"
								to="/benefits/$id"
								params={{ id: grant.benefitId }}
								title={grant.benefitId}
							>
								{grant.benefitName}
							</Link>
						}
					/>
					<Field label="Type" value={benefitTypeLabel(grant.benefitType)} />
					<Field
						label="Customer"
						mono={grant.customerName === null}
						value={customerLink}
					/>
					<Field label="Source" value={source} />
					<Field label="Granted" value={timeValue(grant.grantedAt)} />
					<Field
						label="Revoked"
						value={timeValue(grant.revokedAt)}
						hideWhenNull
					/>
					<Field label="Created" value={timeValue(grant.createdAt)} />
					<Field
						label="Updated"
						value={timeValue(grant.updatedAt)}
						hideWhenNull
					/>
				</FieldGrid>
			</Card>

			{delivered || fulfillments.length > 0 ? (
				<RelatedCard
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
					empty="No delivery has started for this grant yet."
				/>
			) : null}

			{issuesKeys || licenseKeys.length > 0 ? (
				<RelatedCard
					title="License keys"
					columns={LICENSE_KEY_COLUMNS}
					rows={licenseKeys}
					empty={licenseKeysEmpty}
				/>
			) : null}

			<Card className="domain-card">
				<h2 className="domain-card__title">Properties</h2>
				<BenefitPropertiesList
					type={grant.benefitType}
					properties={grant.properties}
				/>
			</Card>

			<TimelineCard
				events={events}
				record="grant"
				viewAll={
					<Link
						to="/events"
						search={{
							...initialEventsSearch,
							objectType: "benefit_grant",
							objectId: physicalId(grant.id),
						}}
						className="domain-field__link"
						aria-label="View all timeline events"
					>
						View all
					</Link>
				}
			/>
		</DetailPage>
	);
};
