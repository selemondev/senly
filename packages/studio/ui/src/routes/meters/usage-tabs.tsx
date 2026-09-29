import { Tabs, TabsList, TabsTrigger } from "@senly/ui/tabs";
import { useNavigate } from "@tanstack/react-router";
import type { ReactElement } from "react";

import { initialUsageEventsSearch } from "../usage-events/search";
import { initialMetersSearch } from "./search";

type UsageView = "meters" | "events";

/**
 * Usage is two views, each its own route so a filtered link to either
 * survives a reload. Replaced, not pushed, as the webhooks views are: a tab
 * switch is not a back-button stop.
 */
export const UsageHead = ({ view }: { view: UsageView }): ReactElement => {
	const navigate = useNavigate();
	return (
		<>
			<h1 className="domain-list__title">Usage</h1>
			<Tabs
				value={view}
				onValueChange={(next: UsageView) => {
					if (next === view) return;
					void (next === "meters"
						? navigate({
								to: "/meters",
								search: initialMetersSearch,
								replace: true,
							})
						: navigate({
								to: "/usage-events",
								search: initialUsageEventsSearch,
								replace: true,
							}));
				}}
			>
				<TabsList aria-label="Usage views">
					<TabsTrigger value="meters">Meters</TabsTrigger>
					<TabsTrigger value="events">Events</TabsTrigger>
				</TabsList>
			</Tabs>
		</>
	);
};
