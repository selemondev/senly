import type { ReactElement } from "react";

import { FacetFilter } from "../components/data-table/facet-filter";

export const ActiveFacet = ({
	value,
	onChange,
	inactiveLabel = "Archived",
}: {
	value: boolean | undefined;
	onChange: (active: boolean | undefined) => void;
	inactiveLabel?: string;
}): ReactElement => (
	<FacetFilter
		title="Status"
		options={[
			{ value: "active", label: "Active", tone: "positive" },
			{ value: "inactive", label: inactiveLabel, tone: "neutral" },
		]}
		selected={value === undefined ? [] : [value ? "active" : "inactive"]}
		onChange={(values) =>
			onChange(values.length === 1 ? values[0] === "active" : undefined)
		}
	/>
);
