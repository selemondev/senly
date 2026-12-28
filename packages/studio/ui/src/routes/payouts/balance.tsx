import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { Skeleton } from "@senly/ui/react/skeleton";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import type { BalanceApp } from "../../../../src/lanes/domain/contract";
import { TimeCell } from "../../components/time-cell";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatMoney } from "../../lib/domain-format";
import { providerLabel } from "../../lib/domain-labels";
import { usePayoutBalance, useRequestPayoutBalance } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { hasNewBalanceReport, payoutAccountsOf } from "./format";

import "./payouts.css";

const POLL_MS = 2_000;
const WAIT_MS = 30_000;

type Wait = { requestedAt: string; since: string | null; until: number };

export const PayoutBalanceStrip = ({
	route,
	name,
}: {
	route: BalanceApp;
	name?: string;
}): ReactElement => {
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [wait, setWait] = useState<Wait | null>(null);
	const [timedOut, setTimedOut] = useState(false);
	const balance = usePayoutBalance(
		client,
		route,
		wait === null ? false : POLL_MS,
	);
	const request = useRequestPayoutBalance(client, route.app);
	const readAt = balance.data?.readAt ?? null;

	useEffect(() => {
		if (wait === null) return;
		if (hasNewBalanceReport(readAt, wait)) {
			setWait(null);
			return;
		}
		const timer = window.setTimeout(
			() => {
				setWait(null);
				setTimedOut(true);
			},
			Math.max(0, wait.until - Date.now()),
		);
		return () => window.clearTimeout(timer);
	}, [wait, readAt]);

	const refreshing = request.isPending || wait !== null;
	const refresh = (): void => {
		if (refreshing || handshake.readOnly || !balance.data || balance.isError)
			return;
		setTimedOut(false);
		request.mutate(undefined, {
			onSuccess: ({ requestedAt }) =>
				setWait({ requestedAt, since: readAt, until: Date.now() + WAIT_MS }),
		});
	};

	if (balance.error !== null) {
		return (
			<DomainErrorPanel
				error={balance.error}
				showBack={false}
				onRetry={() => void balance.refetch()}
			/>
		);
	}

	const accounts =
		balance.data === undefined ? [] : payoutAccountsOf(balance.data);
	const message =
		wait !== null
			? "Waiting for a newer report…"
			: timedOut
				? "No newer report yet. Check again in a moment."
				: "";

	return (
		<Card
			className="domain-card payout-balance"
			aria-busy={balance.isPending || refreshing}
		>
			<div className="payout-balance__figure">
				<h2 className="payout-balance__label">
					{name ?? providerLabel(route.provider)} payout balances
				</h2>
				{balance.isPending ? (
					<Skeleton className="payout-balance__skeleton" />
				) : accounts.length === 0 ? (
					<p className="payout-balance__stamp">
						{readAt === null ? "No balance report yet" : "No accounts reported"}
					</p>
				) : (
					<div
						className="payout-balance__accounts"
						data-testid="payout-account-balances"
					>
						{accounts.map((account) => (
							<p
								key={`${account.name}:${account.currency}`}
								className="payout-balance__value"
								data-account={account.name}
								data-currency={account.currency}
								translate="no"
							>
								<span>{account.name}</span>
								<strong>
									{formatMoney(account.available, account.currency, "code")}
								</strong>
							</p>
						))}
					</div>
				)}
			</div>
			<p className="payout-balance__stamp">
				{readAt !== null ? (
					<TimeCell iso={readAt} prefix="Last report" />
				) : null}
			</p>
			<Button
				variant="outline"
				size="sm"
				className="payout-balance__refresh"
				pending={refreshing}
				disabled={handshake.readOnly || balance.isPending || refreshing}
				focusableWhenDisabled
				aria-label={
					handshake.readOnly
						? disabledActionLabel(
								`Refresh balance for ${route.provider}`,
								READ_ONLY_REASON,
							)
						: `Refresh balance for ${route.provider}`
				}
				onClick={refresh}
			>
				<RefreshCw aria-hidden="true" data-icon="inline-start" />
				Refresh balance
			</Button>
			<p role="status" className="payout-balance__status">
				{message}
			</p>
		</Card>
	);
};
