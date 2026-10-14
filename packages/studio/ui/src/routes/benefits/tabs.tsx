import { Tabs, TabsList, TabsTrigger } from "@senly/ui/tabs";
import { useNavigate } from "@tanstack/react-router";
import type { ReactElement } from "react";

import { initialBenefitGrantsSearch } from "../benefit-grants/search";
import { initialBenefitsSearch } from "./search";

type BenefitsView = "benefits" | "grants";

/** Each view is its own route so a filtered link survives a reload; switching tabs replaces history. */
export const BenefitsTabs = ({
	view,
}: {
	view: BenefitsView;
}): ReactElement => {
	const navigate = useNavigate();
	return (
		<>
			<h1 className="domain-list__title">Benefits</h1>
			<Tabs
				value={view}
				onValueChange={(next: BenefitsView) => {
					if (next === view) return;
					void (next === "benefits"
						? navigate({
								to: "/benefits",
								search: initialBenefitsSearch,
								replace: true,
							})
						: navigate({
								to: "/benefit-grants",
								search: initialBenefitGrantsSearch,
								replace: true,
							}));
				}}
			>
				<TabsList aria-label="Benefits views">
					<TabsTrigger value="benefits">Benefits</TabsTrigger>
					<TabsTrigger value="grants">Grants</TabsTrigger>
				</TabsList>
			</Tabs>
		</>
	);
};
