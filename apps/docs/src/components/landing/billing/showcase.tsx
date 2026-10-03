"use client";

import { AutoTabs, Frame } from "@/components/landing/kit/client";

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

export function BillingShowcase() {
	return (
		<Frame title="acme.app/billing">
			<div className="p-2 sm:p-3">
				<AutoTabs
					label="Billing models"
					durationMs={6000}
					tabs={TABS}
					render={(id) => <Mock id={id} />}
				/>
			</div>
		</Frame>
	);
}
