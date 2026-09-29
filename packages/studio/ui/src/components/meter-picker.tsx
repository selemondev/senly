import { Button } from "@senly/ui/button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@senly/ui/combobox";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import type { ReactElement } from "react";

import { DOMAIN_LIST_LIMIT_MAX } from "../../../src/lanes/domain/contract";
import type {
	MeterListQueryInput,
	MeterSummary,
} from "../../../src/lanes/domain/contract";
import { useMeterList } from "../lib/queries";
import { useDomainClient } from "../routes/customers/client";

/** Shown in place of the picker when the instance has no active meter. */
export const NO_METERS =
	"No active meters yet. Create one under Usage, then come back.";

/** The pickers read one page at the lane's ceiling: an instance runs a handful of meters. */
export const ACTIVE_METERS: MeterListQueryInput = {
	active: true,
	limit: DOMAIN_LIST_LIMIT_MAX,
};

export const ALL_METERS: MeterListQueryInput = { limit: DOMAIN_LIST_LIMIT_MAX };

/**
 * The meter a usage-based price reads, picked from the first page of the
 * instance's active meters, the lane's page ceiling. An instance runs a
 * handful of meters, so the filtering is the combobox's own, over the
 * meter's name. The choice is the whole meter, since a usage-based price
 * takes its aggregation from it.
 *
 * `name` lands on the visible box, not a hidden input, so a sheet's
 * invalid-submit walk can put focus here the way it does on any text box.
 */
export const MeterPicker = ({
	name,
	value,
	invalid,
	disabled,
	onValueChange,
}: {
	name: string;
	value: string | null;
	invalid: boolean;
	disabled: boolean;
	onValueChange: (meter: MeterSummary | null) => void;
}): ReactElement => {
	const client = useDomainClient();
	const meters = useMeterList(client, ACTIVE_METERS);

	if (meters.error !== null) {
		return (
			<div className="price-sheet__notice" role="status">
				<span>Couldn't load this instance's meters.</span>
				<Button
					variant="outline"
					size="sm"
					onClick={() => {
						void meters.refetch();
					}}
				>
					Retry
				</Button>
			</div>
		);
	}

	const rows = meters.data?.data ?? [];
	if (meters.data !== undefined && rows.length === 0) {
		return (
			<p className="price-sheet__notice" role="status">
				{NO_METERS}
			</p>
		);
	}

	const byId = new Map(rows.map((meter) => [meter.id, meter]));
	return (
		<Combobox
			items={rows.map((meter) => meter.id)}
			value={value}
			disabled={disabled || meters.isPending}
			// A price duplicated from one whose meter was since deactivated still
			// names it, by id, rather than showing an empty box.
			itemToStringLabel={(id: unknown) =>
				byId.get(String(id))?.name ?? String(id)
			}
			onValueChange={(next: unknown) =>
				onValueChange(
					typeof next === "string" ? (byId.get(next) ?? null) : null,
				)
			}
		>
			<ComboboxInput
				name={name}
				aria-label="Meter"
				aria-invalid={invalid || undefined}
				placeholder={meters.isPending ? "Loading meters…" : "Search meters"}
				autoComplete="off"
				spellCheck={false}
			/>
			<ComboboxContent>
				<ComboboxEmpty>No meter matches that name.</ComboboxEmpty>
				<ComboboxList>
					{(id: string) => {
						const meter = byId.get(id);
						return (
							<ComboboxItem key={id} value={id}>
								<span className="price-sheet__option">
									<span>{meter?.name ?? id}</span>
									<span className="price-sheet__option-hint" translate="no">
										{meter?.eventName ?? ""}
									</span>
								</span>
							</ComboboxItem>
						);
					}}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
};

/** Each event name once, sorted, plus one the URL already holds so its select can show it. */
export const distinctEventNames = (
	meters: readonly { eventName: string }[],
	keep?: string,
): string[] => {
	const names = new Set(meters.map((meter) => meter.eventName));
	if (keep !== undefined) names.add(keep);
	return [...names].sort();
};

/**
 * The event name a usage event carries, picked from the active meters'
 * names: an event no active meter takes is refused by the SDK. Each name
 * hints at the meters that count it.
 */
export const EventNamePicker = ({
	name,
	value,
	invalid,
	disabled,
	onValueChange,
}: {
	name: string;
	value: string | null;
	invalid: boolean;
	disabled: boolean;
	onValueChange: (eventName: string | null) => void;
}): ReactElement => {
	const client = useDomainClient();
	const meters = useMeterList(client, ACTIVE_METERS);

	if (meters.error !== null) {
		return (
			<div className="price-sheet__notice" role="status">
				<span>Couldn't load this instance's meters.</span>
				<Button
					variant="outline"
					size="sm"
					onClick={() => {
						void meters.refetch();
					}}
				>
					Retry
				</Button>
			</div>
		);
	}

	const rows = meters.data?.data ?? [];
	if (meters.data !== undefined && rows.length === 0) {
		return (
			<p className="price-sheet__notice" role="status">
				{NO_METERS}
			</p>
		);
	}

	return (
		<Combobox
			items={distinctEventNames(rows)}
			value={value}
			disabled={disabled || meters.isPending}
			onValueChange={(next: string | null) => onValueChange(next)}
		>
			<ComboboxInput
				name={name}
				aria-label="Event name"
				aria-invalid={invalid || undefined}
				translate="no"
				placeholder={
					meters.isPending ? "Loading meters…" : "Search event names"
				}
				autoComplete="off"
				spellCheck={false}
			/>
			<ComboboxContent>
				<ComboboxEmpty>No active meter takes that event name.</ComboboxEmpty>
				<ComboboxList>
					{(eventName: string) => (
						<ComboboxItem key={eventName} value={eventName}>
							<span className="price-sheet__option">
								<span translate="no">{eventName}</span>
								<span className="price-sheet__option-hint">
									{rows
										.filter((meter) => meter.eventName === eventName)
										.map((meter) => meter.name)
										.join(", ")}
								</span>
							</span>
						</ComboboxItem>
					)}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
};

/** The select's "no filter" item; a Select needs non-empty values. */
const ALL = "__all";

/**
 * A list toolbar's event name filter, over every meter's event name. A name
 * the URL carries stays offered, so a link from a meter shows its filter.
 */
export const EventNameFilter = ({
	value,
	onValueChange,
}: {
	value: string | undefined;
	onValueChange: (eventName: string | undefined) => void;
}): ReactElement => {
	const client = useDomainClient();
	const meters = useMeterList(client, ALL_METERS);
	const names = distinctEventNames(meters.data?.data ?? [], value);
	return (
		<Select
			items={{
				[ALL]: "All event names",
				...Object.fromEntries(names.map((eventName) => [eventName, eventName])),
			}}
			value={value ?? ALL}
			onValueChange={(next: string | null) =>
				onValueChange(next === null || next === ALL ? undefined : next)
			}
		>
			<SelectTrigger
				className="domain-filter"
				aria-label="Filter by event name"
			>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={ALL}>All event names</SelectItem>
				{names.map((eventName) => (
					<SelectItem key={eventName} value={eventName} translate="no">
						{eventName}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
};
