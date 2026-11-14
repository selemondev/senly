import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import type { ReactElement } from "react";

import type {
	CustomerStateBenefit,
	CustomerStateLimit,
} from "../../../../src/lanes/domain/contract";
import type { DomainColumn } from "../../components/domain-columns";
import { RelatedCard } from "../../components/related-cards";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import type { DomainClient } from "../../lib/domain-client";
import { shortId } from "../../lib/domain-format";
import { useCustomerState } from "../../lib/queries";
import { initialBenefitGrantsSearch } from "../benefit-grants/search";
import {
	BenefitDeliveryBadge,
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

const TITLE = "Current benefits";

const EMPTY = "No current benefits for this customer.";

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
		header: "Granted",
		kind: "datetime",
		priority: 3,
		cell: (row) => {
			const grant = row.kind === "override" ? null : newestGrant(row.grants);
			return grant === null ? muted : <TimeCell iso={grant.grantedAt} />;
		},
	},
];

export const CurrentBenefitsCard = ({
	client,
	customerId,
	enabled,
}: {
	client: DomainClient;
	customerId: string;
	enabled: boolean;
}): ReactElement => {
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

	if (state.data === undefined) {
		return (
			<Card className="domain-card" aria-busy={state.error === null}>
				<h2 className="domain-card__title">{TITLE}</h2>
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
		<RelatedCard title={TITLE} columns={COLUMNS} rows={rows} empty={EMPTY} />
	);
};
