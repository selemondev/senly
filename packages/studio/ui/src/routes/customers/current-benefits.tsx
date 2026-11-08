import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import type { ReactElement } from "react";

import type { CustomerStateBenefit } from "../../../../src/lanes/domain/contract";
import type { DomainColumn } from "../../components/domain-columns";
import { RelatedCard } from "../../components/related-cards";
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
	sourceView,
	stateUnavailableNote,
} from "./customer-state-view";
import { DomainErrorPanel } from "./errors";

const TITLE = "Current benefits";

const EMPTY = "No current benefits for this customer.";

type BenefitRow = CustomerStateBenefit & {
	id: string;
	customerId: string;
	generatedAt: number;
};

const muted = <span className="domain-cell--muted">—</span>;

const AccessCell = ({ row }: { row: BenefitRow }): ReactElement => {
	const access = accessView(row);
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
					<Link
						to="/subscriptions/$id"
						params={{ id: source.id }}
						className="domain-row-link"
						title={source.id}
					>
						<span className="domain-row-link__id" translate="no">
							{shortId(source.id)}
						</span>
					</Link>
					<TimeCell
						iso={source.periodEnd}
						format="date"
						prefix={source.periodLabel}
					/>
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

const COLUMNS: ReadonlyArray<DomainColumn<BenefitRow>> = [
	{
		id: "benefit",
		header: "Benefit",
		kind: "text",
		priority: 1,
		cell: (row) => (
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
		cell: (row) => <BenefitTypeBadge type={row.type} />,
	},
	{
		id: "access",
		header: "Access",
		kind: "text",
		priority: 1,
		className: "customer-benefits__access",
		cell: (row) => <AccessCell row={row} />,
	},
	{
		id: "source",
		header: "Source",
		kind: "text",
		priority: 2,
		cell: (row) => <SourceCell row={row} />,
	},
	{
		id: "granted",
		header: "Granted",
		kind: "datetime",
		priority: 3,
		cell: (row) => {
			const grant = newestGrant(row.grants);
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
	const rows = useMemo<BenefitRow[]>(() => {
		if (state.data === undefined) return [];
		const generatedAt = Date.parse(state.data.generatedAt);
		return state.data.benefits.map((benefit) => ({
			...benefit,
			id: benefit.benefitId,
			customerId,
			generatedAt,
		}));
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
