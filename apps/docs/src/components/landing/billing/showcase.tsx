"use client";

import { AutoTabs, Frame } from "@/components/landing/kit/client";

import { BILLING_CALLS, CallChip } from "./call-chip";
import { OneTime } from "./one-time";
import { Seats } from "./seats";
import { Subscriptions } from "./subscriptions";
import { Usage } from "./usage";

type Model = "one-time" | "subscriptions" | "usage" | "seats";

const TABS: { id: Model; label: string }[] = [
	{ id: "one-time", label: "One-time" },
	{ id: "subscriptions", label: "Subscriptions" },
	{ id: "usage", label: "Usage" },
	{ id: "seats", label: "Seats" },
];

function Mock({ id }: { id: Model }) {
	if (id === "subscriptions") return <Subscriptions />;
	if (id === "usage") return <Usage />;
	if (id === "seats") return <Seats />;
	return <OneTime />;
}

function Panel({ id }: { id: Model }) {
	const code = BILLING_CALLS[TABS.findIndex((tab) => tab.id === id)] ?? "";
	return (
		<div className="flex flex-col gap-2 sm:gap-3">
			<CallChip code={code} />
			<Mock id={id} />
		</div>
	);
}

export function BillingShowcase() {
	return (
		<Frame title="acme.app/billing">
			<div className="p-2 sm:p-3">
				<AutoTabs
					label="Billing models"
					durationMs={6000}
					tabs={TABS}
					render={(id) => <Panel id={id} />}
				/>
			</div>
		</Frame>
	);
}
