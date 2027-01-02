import type {
	CheckoutClient,
	CustomerPortalClient,
	StablecoinFamilyClient,
} from "@senly/billing-core";
import { Checkout, CustomerPortal } from "@senly/react";
import { useState } from "react";
import { createRoot } from "react-dom/client";

import {
	demoAccess,
	demoAccount,
	demoAgentOrders,
	demoSeats,
	demoUsageAlerts,
} from "./demo-portal-extras";
import { balanceProps } from "./wallets";

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 600));

function FixturePortal({
	client,
	wallets,
}: {
	client: CustomerPortalClient;
	wallets: readonly StablecoinFamilyClient[];
}) {
	const [orders, setOrders] = useState(demoAgentOrders);
	const [seats, setSeats] = useState(demoSeats);
	const [alerts, setAlerts] = useState(demoUsageAlerts);
	const [account, setAccount] = useState(demoAccount);
	const decide = (id: string, status: "approved" | "rejected") =>
		setOrders((current) =>
			current.map((order) =>
				order.id === id
					? { ...order, status, limit: undefined, approveBy: undefined }
					: order,
			),
		);
	return (
		<CustomerPortal
			client={client}
			locales="en-KE"
			wallets={wallets}
			{...balanceProps}
			stablecoins={{
				assets: ["USDC", "USDT"],
				networks: [
					"Base",
					"Polygon",
					"Ethereum",
					"Arbitrum",
					"Optimism",
					"Solana",
					"Tron",
				],
			}}
			access={demoAccess}
			agentOrders={orders}
			onApproveAgentOrder={async (id) => {
				await settle();
				decide(id, "approved");
			}}
			onRejectAgentOrder={async (id) => {
				await settle();
				decide(id, "rejected");
			}}
			seats={seats}
			onRemoveSeat={(id) =>
				setSeats((current) => ({
					...current,
					holders: current.holders.filter((holder) => holder.id !== id),
				}))
			}
			usageAlerts={alerts}
			onAddUsageAlert={async (input) => {
				await settle();
				setAlerts((current) => [
					...current,
					{ id: `ua_${Date.now()}`, ...input },
				]);
			}}
			onUpdateUsageAlert={async (id, percent) => {
				await settle();
				setAlerts((current) =>
					current.map((alert) =>
						alert.id === id ? { ...alert, percent } : alert,
					),
				);
			}}
			onDeleteUsageAlert={async (id) => {
				await settle();
				setAlerts((current) => current.filter((alert) => alert.id !== id));
			}}
			account={account}
			onSaveAccount={async (update) => {
				await settle();
				setAccount((current) => ({ ...current, ...update }));
			}}
		/>
	);
}

export function mountReactCheckout(
	target: HTMLElement,
	client: CheckoutClient,
	wallets: readonly StablecoinFamilyClient[],
): () => void {
	const root = createRoot(target);
	root.render(
		<Checkout
			client={client}
			merchant={{ name: "Acme" }}
			product={{ name: "Pro Plan" }}
			price={1500}
			total={1500}
			format={{ style: "currency", currency: "KES", maximumFractionDigits: 0 }}
			locales="en-KE"
			wallets={wallets}
			{...balanceProps}
		/>,
	);
	return () => root.unmount();
}

export function mountReactPortal(
	target: HTMLElement,
	client: CustomerPortalClient,
	wallets: readonly StablecoinFamilyClient[],
): () => void {
	const root = createRoot(target);
	root.render(<FixturePortal client={client} wallets={wallets} />);
	return () => root.unmount();
}
