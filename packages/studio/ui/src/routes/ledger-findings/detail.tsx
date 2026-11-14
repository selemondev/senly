import { Card } from "@senly/ui/card";
import { getRouteApi } from "@tanstack/react-router";
import { useRef } from "react";
import type { ReactElement } from "react";

import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import {
	DetailBackLink,
	DetailError,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import { JsonCard } from "../../components/json-card";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { useLedgerFinding } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import {
	initialLedgerFindingsSearch,
	LEDGER_FINDING_SEVERITY_LABELS,
	LEDGER_FINDING_SEVERITY_TONES,
} from "./search";

const route = getRouteApi("/ledger-findings/$id");

const SECTION = "Ledger findings";

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Summary", count: 6 },
	{ kind: "json", title: "Evidence" },
];

export const LedgerFindingDetailPage = (): ReactElement => {
	const { id } = route.useParams();
	const client = useDomainClient();
	const detail = useLedgerFinding(client, id);
	const heading = useRef<HTMLHeadingElement>(null);
	const back = (
		<DetailBackLink to="/ledger-findings" search={initialLedgerFindingsSearch}>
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

	const { finding } = detail.data;
	const title = (
		<span translate="no" title={finding.invariant}>
			{finding.invariant}
		</span>
	);

	return (
		<DetailPage title={finding.invariant} section={SECTION}>
			<DetailHeader
				back={back}
				headingRef={heading}
				title={title}
				status={
					<StatusBadge tone={LEDGER_FINDING_SEVERITY_TONES[finding.severity]}>
						{LEDGER_FINDING_SEVERITY_LABELS[finding.severity]}
					</StatusBadge>
				}
				meta={[
					<DetailStamp key="detected">
						<TimeCell
							iso={finding.detectedAt}
							format="date"
							prefix="Detected"
						/>
					</DetailStamp>,
				]}
				id={finding.id}
				idSubject="finding ID"
			/>

			<Card className="domain-card">
				<h2 className="domain-card__title">Summary</h2>
				<FieldGrid>
					<Field label="Invariant" mono value={finding.invariant} />
					<Field
						label="Severity"
						value={
							<StatusBadge
								tone={LEDGER_FINDING_SEVERITY_TONES[finding.severity]}
							>
								{LEDGER_FINDING_SEVERITY_LABELS[finding.severity]}
							</StatusBadge>
						}
					/>
					<Field label="Detected" value={timeValue(finding.detectedAt)} />
					<Field label="Last seen" value={timeValue(finding.lastSeenAt)} />
					<Field
						label="Resolved"
						value={timeValue(finding.resolvedAt)}
						hideWhenNull
					/>
					<Field label="Finding" span="full" value={finding.detail} />
				</FieldGrid>
			</Card>

			<JsonCard
				title="Evidence"
				sections={[{ label: "Evidence", value: finding.evidence }]}
			/>
		</DetailPage>
	);
};
