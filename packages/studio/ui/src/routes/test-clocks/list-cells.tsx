import { Button } from "@senly/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@senly/ui/dropdown-menu";
import { toast } from "@senly/ui/toast";
import { Link } from "@tanstack/react-router";
import { FastForward } from "lucide-react";
import type { ReactElement } from "react";

import type {
	TestClockListRow,
	TestClockNextEvent,
} from "../../../../src/lanes/domain/contract";
import { EmptyCell } from "../../components/cells";
import {
	formatDate,
	formatDateTime,
	handshakeTimeZone,
} from "../../lib/domain-format";
import { useAdvanceTestClock } from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import { ADVANCE_STEPS, advanceTarget } from "./advance";

const NEXT_EVENT_LABELS: Record<TestClockNextEvent["kind"], string> = {
	renewal: "Renewal",
	trial_end: "Trial ends",
};

export const NextEventCell = ({
	event,
}: {
	event: TestClockNextEvent | null;
}): ReactElement =>
	event === null ? (
		<EmptyCell />
	) : (
		<span title={formatDateTime(event.at)}>
			{`${NEXT_EVENT_LABELS[event.kind]} · ${formatDate(event.at)}`}
		</span>
	);

export const ClockRowActions = ({
	clock,
}: {
	clock: TestClockListRow;
}): ReactElement => {
	const client = useDomainClient();
	const { handshake } = useConnection();
	const advance = useAdvanceTestClock(client, clock.id, "toast");
	const blocked =
		handshake.readOnly || clock.status === "ADVANCING" || advance.isPending;
	const zone = handshakeTimeZone(handshake);
	const run = (to: string): void => {
		advance.mutate(
			{ to },
			{
				onSuccess: (next) =>
					toast.success({
						title:
							next.status === "ADVANCING"
								? "Test clock advancing"
								: "Test clock advanced",
						description: `${next.name} · ${formatDateTime(next.advanceTarget ?? next.frozenTime)}`,
					}),
			},
		);
	};
	const jobSearch = clock.id.replace(/^clock_/, "");
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button
							variant="ghost"
							size="xs"
							disabled={blocked}
							pending={advance.isPending}
						/>
					}
				>
					<FastForward aria-hidden="true" data-icon="inline-start" />
					Advance
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					{ADVANCE_STEPS.map(({ step, label }) => (
						<DropdownMenuItem
							key={step}
							onClick={() => run(advanceTarget(clock.frozenTime, step, zone))}
						>
							{label}
						</DropdownMenuItem>
					))}
					{clock.nextEvent === null ? null : (
						<DropdownMenuItem
							onClick={() => run(clock.nextEvent?.at ?? clock.frozenTime)}
						>
							{`To next event · ${formatDate(clock.nextEvent.at)}`}
						</DropdownMenuItem>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<Link
				to="/jobs/runs"
				search={{ q: jobSearch }}
				className="domain-row-link"
				title="Jobs that mention this clock"
			>
				Jobs
			</Link>
		</>
	);
};
