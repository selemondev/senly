import { toast } from "@senly/ui/react/toast";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { ReactElement } from "react";

import type {
	TestClockListRow,
	TestClockNextEvent,
} from "../../../../src/lanes/domain/contract";
import { EmptyCell } from "../../components/cells";
import type { DetailMenuItem } from "../../components/detail-actions";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import { DomainLaneError } from "../../lib/domain-client";
import {
	formatDate,
	formatDateTime,
	handshakeTimeZone,
} from "../../lib/domain-format";
import { studioQueryKeys } from "../../lib/queries";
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

export const useClockRowItems = (): ((
	clock: TestClockListRow,
) => DetailMenuItem[]) => {
	const client = useDomainClient();
	const { handshake } = useConnection();
	const queryClient = useQueryClient();
	const shown = useRef(false);
	useEffect(() => {
		shown.current = true;
		return () => {
			shown.current = false;
		};
	}, []);
	const refresh = () =>
		queryClient.invalidateQueries({
			queryKey: studioQueryKeys.domain.all(client.id),
		});
	const advance = useMutation({
		mutationFn: ({ id, to }: { id: string; to: string }) =>
			client.advanceTestClock(id, { to }),
		meta: { surface: "toast", shown },
		onSuccess: (next) => {
			void refresh();
			toast.success({
				title:
					next.status === "ADVANCING"
						? "Test clock advancing"
						: "Test clock advanced",
				description: `${next.name} · ${formatDateTime(next.advanceTarget ?? next.frozenTime)}`,
			});
		},
		onError: (error) => {
			if (
				error instanceof DomainLaneError &&
				error.code === "test_clock_advancing"
			) {
				void refresh();
			}
		},
	});
	const zone = handshakeTimeZone(handshake);
	return (clock) => {
		const blocked = handshake.readOnly
			? READ_ONLY_REASON
			: clock.status === "ADVANCING" || advance.isPending
				? "the clock is advancing"
				: null;
		const run = (to: string): void => advance.mutate({ id: clock.id, to });
		const steps: DetailMenuItem[] = ADVANCE_STEPS.map(({ step, label }) => ({
			id: `advance-${step}`,
			label: `Advance ${label}`,
			disabledReason: blocked,
			onSelect: () => run(advanceTarget(clock.frozenTime, step, zone)),
		}));
		const next = clock.nextEvent;
		return [
			...steps,
			...(next === null
				? []
				: [
						{
							id: "advance-next",
							label: `Advance to next event · ${formatDate(next.at)}`,
							disabledReason: blocked,
							onSelect: () => run(next.at),
						},
					]),
			{
				id: "jobs",
				label: "Jobs that mention this clock",
				render: (
					<Link
						to="/jobs/runs"
						search={{ q: clock.id.replace(/^clock_/, "") }}
					/>
				),
			},
		];
	};
};
