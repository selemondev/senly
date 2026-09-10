import { Badge } from "@senly/ui/badge";
import { Skeleton } from "@senly/ui/skeleton";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import type { ReactElement } from "react";

import type { DomainOverview } from "../../../src/lanes/domain/contract";
import { useDomainOverview } from "../lib/queries";
import { useConnection } from "../shell/connection";
import { useDomainClient } from "./customers/client";

import "./customers/domain.css";
import { DomainErrorPanel } from "./customers/errors";
import { formatDateTime } from "./customers/format";
import { initialCustomersSearch } from "./customers/search";

const COUNT = new Intl.NumberFormat();

type CounterKey = keyof DomainOverview["counters"];

/**
 * The dashboard's counters, in reading order. A counter links to its own
 * screen only where that screen exists: phase 2 ships customers, so the rest
 * are inert cards rather than links into a route that would 404.
 */
const COUNTERS: {
	key: CounterKey;
	label: string;
	hint: string;
	to: "/customers" | null;
}[] = [
	{
		key: "customers",
		label: "Customers",
		hint: "All customers on this instance",
		to: "/customers",
	},
	{
		key: "products",
		label: "Products",
		hint: "Catalogue entries",
		to: null,
	},
	{
		key: "activeSubscriptions",
		label: "Active subscriptions",
		hint: "Currently billing",
		to: null,
	},
	{
		key: "openInvoices",
		label: "Open invoices",
		hint: "Issued and not yet settled",
		to: null,
	},
	{
		key: "paymentIntents24h",
		label: "Payment intents · 24h",
		hint: "Created in the last day",
		to: null,
	},
	{
		key: "failedWebhooks24h",
		label: "Failed webhooks · 24h",
		hint: "Deliveries that did not succeed",
		to: null,
	},
];

const CounterBody = ({
	label,
	hint,
	value,
}: {
	label: string;
	hint: string;
	value: number | null;
}): ReactElement => (
	<>
		<span className="domain-counter__label">{label}</span>
		{value === null ? (
			<Skeleton className="domain-counter__skeleton" />
		) : (
			<span className="domain-counter__value">{COUNT.format(value)}</span>
		)}
		<span className="domain-counter__hint">{hint}</span>
	</>
);

const Fact = ({ label, value }: { label: string; value: string }) => (
	<div className="studio-fact">
		<dt>{label}</dt>
		<dd>{value}</dd>
	</div>
);

export const OverviewPage = (): ReactElement => {
	const { handshake, client } = useConnection();
	const domain = useDomainClient();
	const overview = useDomainOverview(domain);
	const counters = overview.data?.counters;

	return (
		<div className="domain-overview">
			<div className="studio-page__head">
				<h1 className="studio-page__title">{handshake.appName}</h1>
				<Badge variant="secondary">{handshake.environment}</Badge>
				{handshake.readOnly ? (
					<Badge variant="secondary">read-only</Badge>
				) : null}
				{overview.data === undefined ? null : (
					<span className="domain-overview__stamp">
						as of {formatDateTime(overview.data.generatedAt)}
					</span>
				)}
			</div>

			{overview.error === null ? (
				<div className="domain-counters">
					{COUNTERS.map((counter) => {
						const value = counters?.[counter.key] ?? null;
						if (counter.to === null) {
							return (
								<div className="domain-counter" key={counter.key}>
									<CounterBody
										label={counter.label}
										hint={counter.hint}
										value={value}
									/>
								</div>
							);
						}
						return (
							<Link
								to={counter.to}
								search={initialCustomersSearch}
								key={counter.key}
								className="domain-counter domain-counter--link"
							>
								<CounterBody
									label={counter.label}
									hint={counter.hint}
									value={value}
								/>
								<ChevronRight
									size={14}
									aria-hidden="true"
									className="domain-counter__chevron"
								/>
							</Link>
						);
					})}
				</div>
			) : (
				<DomainErrorPanel
					error={overview.error}
					onRetry={() => {
						void overview.refetch();
					}}
				/>
			)}

			<section className="domain-connection">
				<h2 className="domain-connection__title">Connection</h2>
				<dl className="studio-facts">
					<Fact label="Connector" value={client.target} />
					<Fact label="Connector version" value={handshake.connectorVersion} />
					<Fact label="Protocol" value={handshake.protocolVersion} />
					<Fact label="API version" value={handshake.apiVersion} />
				</dl>
			</section>
		</div>
	);
};
