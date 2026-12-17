import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@senly/ui/react/tooltip";
import { Link } from "@tanstack/react-router";
import { Clock } from "lucide-react";
import type { ReactElement } from "react";

export type TestClockRef = {
	id: string;
	name?: string | null | undefined;
};

export const TestClockBadge = ({ id, name }: TestClockRef): ReactElement => {
	const named = name !== null && name !== undefined && name !== "";
	const label = named ? `Test clock ${name}` : `Test clock ${id}`;
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Link
						to="/test-clocks/$id"
						params={{ id }}
						className="domain-clock-badge"
						aria-label={`${label}. Time is simulated.`}
					/>
				}
			>
				<Clock aria-hidden="true" />
			</TooltipTrigger>
			<TooltipContent>{`${label}. Time is simulated.`}</TooltipContent>
		</Tooltip>
	);
};
