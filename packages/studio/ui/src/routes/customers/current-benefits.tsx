import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@senly/ui/toggle-group";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import type {
	CustomerStateBenefit,
	CustomerStateLimit,
} from "../../../../src/lanes/domain/contract";
import type { RelatedRow } from "../../../../src/lanes/domain/related/contract";
import { EmptyCell, LinkedRecordCell, TextCell } from "../../components/cells";
import type { DomainColumn } from "../../components/domain-columns";
import { RelatedCard } from "../../components/related-cards";
import { withIdColumn, withSortKeys } from "../../components/related-columns";
import type { RelatedColumn } from "../../components/related-columns";
import { RelatedPagedTable } from "../../components/related-table";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import type { DomainClient } from "../../lib/domain-client";
import { shortId } from "../../lib/domain-format";
import { useCustomerState } from "../../lib/queries";
import { initialBenefitGrantsSearch } from "../benefit-grants/search";
import {
	BENEFIT_GRANT_STATUS_LABELS,
	BenefitDeliveryBadge,
	BenefitGrantStatusBadge,
	BenefitTypeBadge,
	LicenseKeyStatusBadge,
} from "../benefits/state";
import {
	accessView,
	newestGrant,
	otherGrantsLabel,
	overrideOnlyLimits,
	sourceView,
	stateUnavailableNote,
} from "./customer-state-view";
import type { OverrideLimitView } from "./customer-state-view";
import { DomainErrorPanel } from "./errors";

const TITLE = "Benefits";

const EMPTY_ACTIVE = "No active benefits for this customer.";

type BenefitView = "active" | "all";

const OVERRIDE_NAME = "Entitlement override";

type BenefitRow = CustomerStateBenefit & {
	kind: "benefit";
	id: string;
	customerId: string;
	generatedAt: number;
	limits: ReadonlyArray<CustomerStateLimit>;
};

type OverrideRow = OverrideLimitView & { kind: "override"; id: string };

type Row = BenefitRow | OverrideRow;

const muted = <span className="domain-cell--muted">—</span>;

const LimitAccess = ({
	limit,
	limitKey,
	overridden,
}: {
	limit: string;
	limitKey: string;
	overridden: boolean;
}): ReactElement => (
	<span className="customer-benefits__stack">
		<span className="customer-benefits__item">
			<span>{limit}</span>
			{overridden ? <StatusBadge tone="info">Override</StatusBadge> : null}
		</span>
		<code translate="no">{limitKey}</code>
	</span>
);

const SubscriptionLink = ({ id }: { id: string }): ReactElement => (
	<Link
		to="/subscriptions/$id"
		params={{ id }}
		className="domain-row-link"
		title={id}
	>
		<span className="domain-row-link__id" translate="no">
			{shortId(id)}
		</span>
	</Link>
);

const AccessCell = ({ row }: { row: BenefitRow }): ReactElement => {
	const access = accessView(row, row.limits);
	switch (access.kind) {
		case "credits":
			return (
				<div className="customer-benefits__stack">
					<span>{access.balance}</span>
					<code translate="no">{access.meterSlug}</code>
					{access.credits.length === 0 ? null : (
						<ul className="customer-benefits__list">
							{access.credits.map((credit) => (
								<li className="customer-benefits__item" key={credit.key}>
									<span>{credit.remaining}</span>
									{credit.expiresAt === null ? (
										<span className="domain-cell--muted">No expiry</span>
									) : (
										<TimeCell
											iso={credit.expiresAt}
											format="date"
											prefix={
												Date.parse(credit.expiresAt) <= row.generatedAt
													? "Expired"
													: "Expires"
											}
										/>
									)}
								</li>
							))}
						</ul>
					)}
				</div>
			);
		case "keys":
			return access.keys.length === 0 ? (
				muted
			) : (
				<ul className="customer-benefits__list">
					{access.keys.map((key) => (
						<li className="customer-benefits__item" key={key.id}>
							<code className="customer-benefits__key" translate="no">
								{key.displayKey}
							</code>
							<LicenseKeyStatusBadge status={key.status} />
							{key.expiresAt === null ? (
								<span className="domain-cell--muted">No expiry</span>
							) : (
								<TimeCell iso={key.expiresAt} format="date" prefix="Expires" />
							)}
						</li>
					))}
				</ul>
			);
		case "files":
			return (
				<span className="customer-benefits__stack">
					<span>{access.count}</span>
					<span className="domain-cell--muted">{access.size}</span>
				</span>
			);
		case "deliveries":
			return access.deliveries.length === 0 ? (
				muted
			) : (
				<ul className="customer-benefits__list">
					{access.deliveries.map((delivery) => (
						<li className="customer-benefits__item" key={delivery.grantId}>
							<BenefitDeliveryBadge status={delivery.status} />
							<span>{delivery.linked}</span>
						</li>
					))}
				</ul>
			);
		case "flag":
			return <code translate="no">{access.flag}</code>;
		case "limit":
			return (
				<LimitAccess
					limit={access.limit}
					limitKey={access.key}
					overridden={access.overridden}
				/>
			);
		case "none":
			return muted;
	}
};

const SourceCell = ({ row }: { row: BenefitRow }): ReactElement => {
	const grant = newestGrant(row.grants);
	if (grant === null) return muted;
	const source = sourceView(grant);
	const others = otherGrantsLabel(row.grants.length);
	return (
		<span className="customer-benefits__stack">
			{source.kind === "subscription" ? (
				<>
					<SubscriptionLink id={source.id} />
					<TimeCell
						iso={source.periodEnd}
						format="date"
						prefix={source.periodLabel}
					/>
				</>
			) : source.kind === "manual" ? (
				<>
					<span>Granted by hand</span>
					{source.expiresAt === null ? null : (
						<TimeCell iso={source.expiresAt} format="date" prefix="Ends" />
					)}
				</>
			) : (
				<Link
					to="/payment-intents/$id"
					params={{ id: source.id }}
					className="domain-row-link"
					title={source.id}
				>
					<span className="domain-row-link__id" translate="no">
						{shortId(source.id)}
					</span>
				</Link>
			)}
			{others === null ? null : (
				<Link
					to="/benefit-grants"
					search={{
						...initialBenefitGrantsSearch,
						customer: row.customerId,
						benefit: row.benefitId,
						status: "GRANTED",
					}}
					className="domain-field__link"
				>
					{others}
				</Link>
			)}
		</span>
	);
};

const COLUMNS: ReadonlyArray<DomainColumn<Row>> = [
	{
		id: "benefit",
		header: "Benefit",
		kind: "text",
		priority: 1,
		cell: (row) =>
			row.kind === "override" ? (
				<span className="customer-benefits__name">{OVERRIDE_NAME}</span>
			) : (
				<Link
					to="/benefits/$id"
					params={{ id: row.benefitId }}
					className="domain-field__link"
					title={`Open ${row.benefitId}`}
				>
					<span className="customer-benefits__name">{row.name}</span>
				</Link>
			),
	},
	{
		id: "type",
		header: "Type",
		kind: "status",
		priority: 2,
		cell: (row) => (
			<BenefitTypeBadge type={row.kind === "override" ? "LIMIT" : row.type} />
		),
	},
	{
		id: "access",
		header: "Access",
		kind: "text",
		priority: 1,
		className: "customer-benefits__access",
		cell: (row) =>
			row.kind === "override" ? (
				<LimitAccess limit={row.limit} limitKey={row.key} overridden />
			) : (
				<AccessCell row={row} />
			),
	},
	{
		id: "source",
		header: "Source",
		kind: "text",
		priority: 2,
		cell: (row) =>
			row.kind === "override" ? (
				<SubscriptionLink id={row.subscriptionId} />
			) : (
				<SourceCell row={row} />
			),
	},
	{
		id: "granted",
		header: "Granted at",
		kind: "datetime",
		priority: 3,
		cell: (row) => {
			const grant = row.kind === "override" ? null : newestGrant(row.grants);
			return grant === null ? muted : <TimeCell iso={grant.grantedAt} />;
		},
	},
];

const GRANT_FILTER_LABELS = {
	status: BENEFIT_GRANT_STATUS_LABELS,
};

const GRANT_COLUMNS: ReadonlyArray<
	DomainColumn<RelatedRow<"customers.benefit-grants">>
> = [
	{
		id: "benefit",
		header: "Benefit",
		kind: "text",
		priority: 1,
		required: true,
		className: "domain-rows__name",
		title: (grant) => grant.benefitName,
		cell: (grant) => (
			<Link
				to="/benefit-grants/$id"
				params={{ id: grant.id }}
				className="domain-rows__link"
			>
				<span className="domain-cell__clip">{grant.benefitName}</span>
			</Link>
		),
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		priority: 1,
		cell: (grant) => (
			<StatusCell>
				<BenefitGrantStatusBadge status={grant.status} />
			</StatusCell>
		),
	},
	{
		id: "delivery",
		header: "Delivery",
		kind: "status",
		priority: 2,
		cell: (grant) =>
			grant.fulfillmentStatus === null ? (
				<EmptyCell />
			) : (
				<StatusCell>
					<BenefitDeliveryBadge status={grant.fulfillmentStatus} />
				</StatusCell>
			),
	},
	{
		id: "source",
		header: "Source",
		kind: "id",
		priority: 3,
		cell: (grant) => {
			if (grant.subscriptionId !== null) {
				return (
					<LinkedRecordCell
						link={{
							to: "/subscriptions/$id",
							params: { id: grant.subscriptionId },
						}}
						id={grant.subscriptionId}
						label={`Subscription ${shortId(grant.subscriptionId)}`}
					/>
				);
			}
			if (grant.paymentIntentId !== null) {
				return (
					<LinkedRecordCell
						link={{
							to: "/payment-intents/$id",
							params: { id: grant.paymentIntentId },
						}}
						id={grant.paymentIntentId}
						label={`Payment ${shortId(grant.paymentIntentId)}`}
					/>
				);
			}
			return <EmptyCell />;
		},
	},
	{
		id: "granted",
		header: "Granted at",
		kind: "datetime",
		priority: 3,
		cell: (grant) => <TimeCell iso={grant.grantedAt} />,
	},
	{
		id: "revoked",
		header: "Revoked at",
		kind: "datetime",
		priority: 3,
		hiddenByDefault: true,
		cell: (grant) => <TimeCell iso={grant.revokedAt} />,
	},
	{
		id: "error",
		header: "Error",
		kind: "text",
		priority: 2,
		hiddenByDefault: true,
		title: (grant) => grant.error ?? undefined,
		cell: (grant) => <TextCell value={grant.error} clip />,
	},
	{
		id: "created",
		header: "Created",
		kind: "datetime",
		priority: 3,
		hiddenByDefault: true,
		cell: (grant) => <TimeCell iso={grant.createdAt} />,
	},
];

const GRANT_TABLE_COLUMNS: RelatedColumn<
	RelatedRow<"customers.benefit-grants">
>[] = withIdColumn(
	withSortKeys(GRANT_COLUMNS, {
		status: "status",
		granted: "grantedAt",
		created: "created",
	}),
	(grant) => grant.id,
);

export const BenefitsCard = ({
	client,
	customerId,
	enabled,
}: {
	client: DomainClient;
	customerId: string;
	enabled: boolean;
}): ReactElement => {
	const [view, setView] = useState<BenefitView>("active");
	const state = useCustomerState(client, customerId, enabled);
	const rows = useMemo<Row[]>(() => {
		if (state.data === undefined) return [];
		const { benefits, limits = [] } = state.data;
		const generatedAt = Date.parse(state.data.generatedAt);
		return [
			...benefits.map((benefit): Row => ({
				...benefit,
				kind: "benefit",
				id: benefit.benefitId,
				customerId,
				generatedAt,
				limits,
			})),
			...overrideOnlyLimits(benefits, limits).map((override): Row => ({
				...override,
				kind: "override",
				id: override.overrideId,
			})),
		];
	}, [state.data, customerId]);
	const note = state.error === null ? null : stateUnavailableNote(state.error);

	const toggle = (
		<ToggleGroup
			className="customer-benefits__toggle"
			aria-label="Show active benefits or all grants"
			value={[view]}
			onValueChange={(next: unknown[]) => {
				if (next[0] === "active" || next[0] === "all") setView(next[0]);
			}}
		>
			<ToggleGroupItem value="active">Active</ToggleGroupItem>
			<ToggleGroupItem value="all">All</ToggleGroupItem>
		</ToggleGroup>
	);

	if (view === "all") {
		return (
			<RelatedPagedTable
				relation="customers.benefit-grants"
				parentId={customerId}
				title={TITLE}
				noun="benefit grants"
				columns={GRANT_TABLE_COLUMNS}
				filterLabels={GRANT_FILTER_LABELS}
				actions={toggle}
			/>
		);
	}

	if (state.data === undefined) {
		return (
			<Card
				className="domain-card"
				aria-busy={state.error === null}
				data-pending={state.isLoading || undefined}
			>
				<div className="domain-related__head">
					<h2 className="domain-card__title">{TITLE}</h2>
					<div className="domain-related__actions">{toggle}</div>
				</div>
				{state.error === null ? (
					<div className="domain-skeleton-rows" aria-hidden="true">
						<Skeleton className="domain-line domain-line--row" />
						<Skeleton className="domain-line domain-line--row" />
					</div>
				) : note !== null ? (
					<p className="domain-related__empty">{note}</p>
				) : (
					<DomainErrorPanel
						error={state.error}
						showBack={false}
						onRetry={() => void state.refetch()}
					/>
				)}
			</Card>
		);
	}

	return (
		<RelatedCard
			title={TITLE}
			columns={COLUMNS}
			rows={rows}
			empty={EMPTY_ACTIVE}
			actions={toggle}
		/>
	);
};
