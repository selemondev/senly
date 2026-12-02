import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { Skeleton } from "@senly/ui/react/skeleton";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import { TimeCell } from "../../components/time-cell";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatMoney } from "../../lib/domain-format";
import { usePayoutBalance, useRequestPayoutBalance } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { payoutAccountsOf } from "./format";

import "./payouts.css";

const POLL_MS = 2_000;
const WAIT_MS = 30_000;

type Wait = { since: string | null; until: number };

export const PayoutBalanceStrip = (): ReactElement => {
	const client = useDomainClient();
	const { handshake } = useConnection();
	const [wait, setWait] = useState<Wait | null>(null);
	const [timedOut, setTimedOut] = useState(false);
	const balance = usePayoutBalance(client, wait === null ? false : POLL_MS);
	const request = useRequestPayoutBalance(client);
	const readAt = balance.data?.readAt ?? null;

	useEffect(() => {
		if (wait === null) return;
		if (balance.data !== undefined && readAt !== wait.since) {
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
	}, [wait, readAt, balance.data]);

	const refreshing = request.isPending || wait !== null;
	const refresh = (): void => {
		if (refreshing || handshake.readOnly) return;
		setTimedOut(false);
		request.mutate(undefined, {
			onSuccess: () => setWait({ since: readAt, until: Date.now() + WAIT_MS }),
		});
	};

	if (balance.error !== null && balance.data === undefined) {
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
			? "Waiting for provider to answer…"
			: timedOut
				? "The provider has not answered yet. Refresh again in a moment."
				: "";

	return (
		<Card className="domain-card payout-balance" aria-busy={balance.isPending}>
			<div className="payout-balance__figure">
				<h2 className="payout-balance__label">Account balances</h2>
				{balance.isPending ? (
					<Skeleton className="payout-balance__skeleton" />
				) : accounts.length === 0 ? (
					<p className="payout-balance__value">—</p>
				) : (
					<div
						className="domain-stack"
						data-testid="payout-account-balances"
						style={{ gap: "0.25rem" }}
					>
						{accounts.map((account) => (
							<p
								key={`${account.name}:${account.currency}`}
								className="payout-balance__value"
								data-account={account.name}
								data-currency={account.currency}
								translate="no"
							>
								{`${account.name}: ${formatMoney(account.available, account.currency)}`}
							</p>
						))}
					</div>
				)}
			</div>
			<p className="payout-balance__stamp">
				{balance.isPending ? null : readAt === null || accounts.length === 0 ? (
					"Not read yet"
				) : (
					<TimeCell iso={readAt} prefix="Read" />
				)}
			</p>
			<Button
				variant="outline"
				size="sm"
				className="payout-balance__refresh"
				pending={refreshing}
				disabled={handshake.readOnly}
				focusableWhenDisabled
				aria-label={
					handshake.readOnly
						? disabledActionLabel("Refresh balance", READ_ONLY_REASON)
						: undefined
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
