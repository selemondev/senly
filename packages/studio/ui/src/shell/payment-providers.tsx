import {
	Accordion,
	AccordionContent,
	AccordionItem,
	AccordionTrigger,
} from "@senly/ui/react/accordion";
import { Button } from "@senly/ui/react/button";
import { CopyButton } from "@senly/ui/react/copy-button";
import { Dialog, DialogContent, DialogTitle } from "@senly/ui/react/dialog";
import { Skeleton } from "@senly/ui/react/skeleton";
import type { RefObject } from "react";

import type {
	NetworkReport,
	NetworkState,
	PayoutTerms,
	ProviderCallbackRoute,
	ProviderReason,
} from "../../../src/lanes/domain/contract";
import { StatusBadge } from "../components/status-badge";
import { formatMoney, type StatusTone } from "../lib/domain-format";
import { providerLabel } from "../lib/domain-labels";
import { useProviderReport } from "../lib/queries";
import { useDomainClient } from "../routes/customers/client";
import { DomainErrorPanel } from "../routes/customers/errors";

import "../routes/domain.css";
import "./payment-providers.css";

const states: Record<NetworkState, [string, StatusTone]> = {
	active: ["Active", "positive"],
	unset: ["Not configured", "neutral"],
	mode_blocked: ["Mode blocked", "warning"],
	incomplete: ["Incomplete", "warning"],
	invalid: ["Invalid", "negative"],
	peer_missing: ["Package missing", "warning"],
	account_pending: ["Account pending", "warning"],
};
const ports: Record<NetworkReport["ports"][number], string> = {
	collect: "Payments",
	observe: "Transfers",
	refund: "Refunds",
	payout: "Payouts",
};
const modeLabel = {
	none: "No active providers",
	live: "Live mode",
	test: "Test mode",
};

const setupIssue = (reason: ProviderReason): string => {
	switch (reason.kind) {
		case "missing_variable":
			return (
				"Set " +
				[reason.variable, ...(reason.alternatives ?? [])].join(" or ") +
				"."
			);
		case "invalid_variable":
			return reason.variable + " · " + reason.fix;
		case "missing_package":
			return "Install " + reason.package + ".";
		case "package_load_failed":
			return "Could not load " + reason.package + ".";
		case "test_network_on_live_instance":
			return "Test networks cannot run in live mode.";
		case "instance_mode_changed":
			return "This database already records " + reason.stored + " payments.";
		case "receiving_account_changed":
			return "The receiving account differs from the saved account.";
	}
};

const Network = ({
	network,
	testClockOnly,
}: {
	network: NetworkReport;
	testClockOnly?: boolean;
}) => {
	const simulated = network.testClockPorts ?? [];
	const [label, tone] =
		testClockOnly && simulated.length
			? (["Simulated", "info"] as const)
			: states[network.state];
	const names = network.channels?.length
		? network.channels.join(", ")
		: network.name;
	const issues = [...new Set(network.reasons.map(setupIssue))];
	const warnings = [...new Set(network.warnings.map(setupIssue))];
	return (
		<div className="studio-providers__network">
			<div className="studio-providers__row">
				<strong>{names}</strong>
				<StatusBadge tone={tone}>{label}</StatusBadge>
			</div>
			{!testClockOnly && network.state === "active" ? (
				<p>
					{[
						modeLabel[network.mode],
						...network.ports.map((port) => ports[port]),
					].join(" · ")}
				</p>
			) : null}
			{simulated.length ? (
				<p>
					{["Test clock", ...simulated.map((port) => ports[port])].join(" · ")}
				</p>
			) : null}
			{network.assets.length > 0 ? (
				<p translate="no">{network.assets.join(", ")}</p>
			) : null}
			{issues.length > 0 ? (
				<ul>
					{issues.map((issue) => (
						<li key={issue}>{issue}</li>
					))}
				</ul>
			) : null}
			{warnings.length > 0 ? (
				<>
					<strong>Warnings</strong>
					<ul>
						{warnings.map((warning) => (
							<li key={warning}>{warning}</li>
						))}
					</ul>
				</>
			) : null}
		</div>
	);
};

const deliveryLabel = {
	queue: "Queued event",
	forward: "Forwarded event",
	return: "Customer return",
	validation: "Validation",
} satisfies Record<NonNullable<ProviderCallbackRoute["delivery"]>, string>;

const CallbackURLs = ({
	registration,
	routes,
}: {
	registration: string;
	routes: ProviderCallbackRoute[];
}) => (
	<section className="studio-providers__callbacks">
		<h3>Callback URLs</h3>
		{routes.map((route) => (
			<div key={route.name}>
				<div className="studio-providers__row">
					<span translate="no">
						{route.name} · {route.method}
						{route.delivery ? " · " + deliveryLabel[route.delivery] : ""}
					</span>
					{route.automatic ? (
						<StatusBadge tone="neutral">Automatic</StatusBadge>
					) : (
						<CopyButton
							value={route.url}
							subject={`${registration} ${route.name} URL`}
							size="sm"
							aria-label={`Copy ${registration} ${route.name} URL`}
						>
							Copy
						</CopyButton>
					)}
				</div>
				{route.automatic ? null : <code translate="no">{route.url}</code>}
			</div>
		))}
		{routes.some((route) => route.automatic) ? (
			<p className="studio-providers__hint">
				Automatic callbacks need no setup.
			</p>
		) : null}
	</section>
);

const Limits = ({
	title,
	terms,
	name,
}: {
	title: string;
	terms: PayoutTerms;
	name?: string;
}) => {
	const amount = (value: number) => formatMoney(value, terms.currency, "code");
	return (
		<section className="studio-providers__limits">
			<div className="studio-providers__row">
				<h3>{title}</h3>
				<span>{name ?? providerLabel(terms.provider)}</span>
			</div>
			<p>
				{amount(terms.min)} to {amount(terms.max)} in steps of{" "}
				{amount(terms.step)}
			</p>
		</section>
	);
};

const ProviderReport = () => {
	const report = useProviderReport(useDomainClient());
	if (report.isPending)
		return (
			<div role="status" aria-busy="true">
				Loading payment providers…
				<Skeleton className="studio-providers__loading" />
			</div>
		);
	if (report.isError)
		return (
			<DomainErrorPanel
				error={report.error}
				showBack={false}
				onRetry={() => void report.refetch()}
			/>
		);
	const { providers, mode, storedMode, payouts } = report.data;
	const names = new Map(
		providers.map((provider) => [provider.adapterId, provider.name]),
	);
	const limits = (title: string, choices: PayoutTerms[] | undefined) =>
		choices?.map((terms) => (
			<Limits
				key={title + terms.currency}
				title={title}
				name={names.get(terms.provider)}
				terms={terms}
			/>
		));
	return (
		<>
			<div className="studio-providers__row">
				<span>
					{modeLabel[mode]}
					{storedMode && storedMode !== mode
						? " · Saved mode is " + storedMode
						: ""}
				</span>
				<Button
					variant="outline"
					size="sm"
					pending={report.isFetching}
					onClick={() => void report.refetch()}
				>
					Refresh status
				</Button>
			</div>
			{providers.length ? (
				<Accordion multiple>
					{providers.map((provider) => (
						<AccordionItem key={provider.key} value={provider.key}>
							<AccordionTrigger>
								<span className="studio-providers__name">{provider.name}</span>
								<StatusBadge
									tone={
										provider.testClockOnly
											? "info"
											: provider.status === "active"
												? "positive"
												: "neutral"
									}
								>
									{provider.testClockOnly
										? "Test clock only"
										: provider.status === "active"
											? "Active"
											: "Inactive"}
								</StatusBadge>
							</AccordionTrigger>
							<AccordionContent>
								<p className="studio-providers__registration">
									Registration <code translate="no">{provider.key}</code>
								</p>
								{provider.networks.map((network) => (
									<Network
										key={network.id}
										network={network}
										testClockOnly={provider.testClockOnly}
									/>
								))}
								{provider.callbacks?.length ? (
									<CallbackURLs
										registration={provider.key}
										routes={provider.callbacks}
									/>
								) : null}
							</AccordionContent>
						</AccordionItem>
					))}
				</Accordion>
			) : null}
			{limits("Customer payouts", payouts?.regular)}
			{limits("Test clock payouts", payouts?.testClock)}
			<p className="studio-providers__hint">
				Change provider settings in the app and restart it to apply them.
			</p>
		</>
	);
};

export const PaymentProvidersDialog = ({
	open,
	onOpenChange,
	finalFocus,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	finalFocus: RefObject<HTMLElement | null>;
}) => (
	<Dialog open={open} onOpenChange={onOpenChange}>
		<DialogContent className="studio-providers" finalFocus={finalFocus}>
			<DialogTitle>Payment providers</DialogTitle>
			<ProviderReport />
		</DialogContent>
	</Dialog>
);
