import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { RefreshCw } from "lucide-react";
import type { ReactElement } from "react";

import type {
	NetworkReport,
	NetworkState,
	ProviderReason,
	ProviderReportEntry,
} from "../../../../src/lanes/domain/contract";
import { Field, FieldGrid } from "../../components/detail-fields";
import { DomainEmpty } from "../../components/domain-list-table";
import { StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../lib/domain-format";
import { providerLabel, sentenceCase } from "../../lib/domain-labels";
import { useProviderReport, useX402Facilitator } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";

import "../domain.css";

const PROVIDER_STATUS_TONES: Record<ProviderReportEntry["status"], StatusTone> =
	{
		active: "positive",
		inactive: "neutral",
	};

const NETWORK_STATE_TONES: Record<NetworkState, StatusTone> = {
	active: "positive",
	account_pending: "info",
	unset: "neutral",
	mode_blocked: "warning",
	incomplete: "warning",
	peer_missing: "warning",
	invalid: "negative",
};

export const formatProviderReason = (reason: ProviderReason): string => {
	switch (reason.kind) {
		case "missing_variable": {
			const alts = reason.alternatives;
			return alts !== undefined && alts.length > 0
				? `Missing ${reason.variable} (or ${alts.join(" / ")})`
				: `Missing ${reason.variable}`;
		}
		case "invalid_variable":
			return `${reason.variable}: ${reason.fix} (${reason.code})`;
		case "missing_package":
			return `Missing package ${reason.package} (${reason.install.bun})`;
		case "package_load_failed":
			return `Failed to load ${reason.package} (${reason.errorClass})`;
		case "test_network_on_live_instance":
			return "Test network cannot run on a live instance";
		case "instance_mode_changed":
			return `Instance mode changed from ${reason.stored}`;
		case "receiving_account_changed":
			return "Receiving account changed";
	}
};

const NetworkRow = ({ network }: { network: NetworkReport }): ReactElement => {
	return (
		<div
			className="domain-card"
			data-testid={`provider-network-${network.slug}`}
		>
			<div className="domain-related__head">
				<h3 className="domain-card__title">
					<span>{network.name}</span>
					<code translate="no">{network.slug}</code>
				</h3>
				<div className="domain-related__actions">
					<StatusBadge tone={NETWORK_STATE_TONES[network.state]}>
						{sentenceCase(network.state)}
					</StatusBadge>
					<Badge variant="outline">{sentenceCase(network.mode)}</Badge>
				</div>
			</div>
			<FieldGrid>
				<Field
					label="Assets"
					value={network.assets.length === 0 ? null : network.assets.join(", ")}
				/>
				<Field
					label="Ports"
					value={
						network.ports.length === 0
							? null
							: network.ports.map((port) => sentenceCase(port)).join(", ")
					}
				/>
				<Field
					label="Reasons"
					hideWhenNull
					value={
						network.reasons.length === 0
							? null
							: network.reasons.map(formatProviderReason).join("; ")
					}
				/>
				<Field
					label="Warnings"
					hideWhenNull
					value={
						network.warnings.length === 0
							? null
							: network.warnings.map(formatProviderReason).join("; ")
					}
				/>
			</FieldGrid>
		</div>
	);
};

export const ProviderCard = ({
	entry,
}: {
	entry: ProviderReportEntry;
}): ReactElement => {
	return (
		<Card className="domain-card" data-testid={`provider-card-${entry.key}`}>
			<div className="domain-related__head">
				<h2 className="domain-card__title">{providerLabel(entry.name)}</h2>
				<div className="domain-related__actions">
					<StatusBadge tone={PROVIDER_STATUS_TONES[entry.status]}>
						{sentenceCase(entry.status)}
					</StatusBadge>
				</div>
			</div>
			{entry.packages.length === 0 ? null : (
				<FieldGrid>
					<Field
						label="Packages"
						value={entry.packages
							.map(
								(pkg) =>
									`${pkg.name}@${pkg.range} (${pkg.loaded ? "loaded" : "not loaded"})`,
							)
							.join(", ")}
					/>
				</FieldGrid>
			)}
			{entry.networks.length === 0 ? (
				<p className="domain-related__empty">
					No networks reported for this provider.
				</p>
			) : (
				<div className="domain-stack">
					{entry.networks.map((network) => (
						<NetworkRow key={network.slug} network={network} />
					))}
				</div>
			)}
		</Card>
	);
};

const X402_KIND_LIMIT = 50;

export const X402FacilitatorCard = (): ReactElement => {
	const client = useDomainClient();
	const facilitator = useX402Facilitator(client);
	const view = facilitator.data;
	return (
		<Card
			className="domain-card"
			data-testid="x402-facilitator"
			aria-busy={view === undefined && facilitator.error === null}
		>
			<div className="domain-related__head">
				<h2 className="domain-card__title">x402 facilitator</h2>
				{view === undefined || view.answering === null ? null : (
					<div className="domain-related__actions">
						<StatusBadge tone={view.answering ? "positive" : "negative"}>
							{view.answering ? "Answering" : "Not answering"}
						</StatusBadge>
					</div>
				)}
			</div>
			{facilitator.error !== null ? (
				<DomainErrorPanel
					error={facilitator.error}
					onRetry={() => {
						void facilitator.refetch();
					}}
				/>
			) : view === undefined ? (
				<div className="domain-skeleton-rows" aria-hidden="true">
					<Skeleton className="domain-line domain-line--row" />
					<Skeleton className="domain-line domain-line--row" />
				</div>
			) : view.state === "unset" ? (
				<p className="domain-related__empty">
					Set SENLY_X402_FACILITATOR_URL to charge agents per call with
					senly.x402.protect. The facilitator's origin, health and supported
					kinds appear here.
				</p>
			) : (
				<FieldGrid>
					<Field label="Origin" mono hideWhenNull value={view.origin} />
					<Field
						label="Reasons"
						hideWhenNull
						value={
							view.reasons.length === 0
								? null
								: view.reasons.map(formatProviderReason).join("; ")
						}
					/>
					<Field
						label="Supported kinds"
						mono
						hideWhenNull={view.answering !== true}
						value={
							view.kinds.length === 0
								? view.answering === true
									? "None listed"
									: null
								: view.kinds
										.slice(0, X402_KIND_LIMIT)
										.map(
											(kind) =>
												`${kind.scheme} v${kind.x402Version} on ${kind.network}`,
										)
										.join(", ")
						}
					/>
					<Field
						label="Network checks"
						mono
						hideWhenNull
						value={
							view.networks.length === 0
								? null
								: view.networks
										.map(
											(network) =>
												`${network.network}: ${network.status}${network.code === null ? "" : ` (${network.code})`}`,
										)
										.join(", ")
						}
					/>
				</FieldGrid>
			)}
		</Card>
	);
};

export const ProvidersPage = (): ReactElement => {
	const client = useDomainClient();
	const report = useProviderReport(client);
	const { refresh, refreshing } = useRefresh(report.refetch);

	return (
		<div className="domain-list">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Providers</h1>
					{report.data === undefined ? null : (
						<Badge variant="secondary">{sentenceCase(report.data.mode)}</Badge>
					)}
				</div>
				<div className="domain-list__tools">
					<Button
						variant="ghost"
						size="icon"
						aria-label="Refresh providers"
						pending={refreshing}
						onClick={refresh}
					>
						<RefreshCw aria-hidden="true" />
					</Button>
				</div>
			</div>

			{report.error !== null ? (
				<DomainErrorPanel
					error={report.error}
					onRetry={() => {
						void report.refetch();
					}}
				/>
			) : report.data === undefined ? (
				<Card className="domain-card" aria-busy="true">
					<div className="domain-skeleton-rows" aria-hidden="true">
						<Skeleton className="domain-line domain-line--row" />
						<Skeleton className="domain-line domain-line--row" />
						<Skeleton className="domain-line domain-line--row" />
					</div>
				</Card>
			) : (
				<div className="domain-stack">
					<Card className="domain-card">
						<h2 className="domain-card__title">Instance</h2>
						<FieldGrid>
							<Field label="Mode" value={sentenceCase(report.data.mode)} />
							<Field
								label="Currencies"
								value={
									report.data.currencies.length === 0
										? null
										: report.data.currencies.join(", ")
								}
							/>
							<Field
								label="Providers"
								value={String(report.data.providers.length)}
							/>
						</FieldGrid>
					</Card>

					<X402FacilitatorCard />

					{report.data.providers.length === 0 ? (
						<DomainEmpty
							title="No providers configured"
							body="Configured payment providers and their networks appear here."
						/>
					) : (
						report.data.providers.map((entry) => (
							<ProviderCard key={entry.key} entry={entry} />
						))
					)}
				</div>
			)}
		</div>
	);
};
