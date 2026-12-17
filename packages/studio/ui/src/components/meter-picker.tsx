import { Button } from "@senly/ui/react/button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@senly/ui/react/combobox";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import type { ReactElement } from "react";

import { DOMAIN_LIST_LIMIT_MAX } from "../../../src/lanes/domain/contract";
import type {
	MeterListQueryInput,
	MeterSummary,
} from "../../../src/lanes/domain/contract";
import { useMeterList } from "../lib/queries";
import { useDomainClient } from "../routes/customers/client";

export const NO_METERS =
	"No active meters yet. Create one under Usage, then come back.";

export const ACTIVE_METERS: MeterListQueryInput = {
	active: true,
	limit: DOMAIN_LIST_LIMIT_MAX,
};

export const ALL_METERS: MeterListQueryInput = { limit: DOMAIN_LIST_LIMIT_MAX };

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
					data-action-tone="info"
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
			itemToStringLabel={(id: string) => byId.get(id)?.name ?? id}
			onValueChange={(next: string | null) =>
				onValueChange(next === null ? null : (byId.get(next) ?? null))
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

export const distinctEventNames = (
	meters: readonly { eventName: string }[],
	keep?: string,
): string[] => {
	const names = new Set(meters.map((meter) => meter.eventName));
	if (keep !== undefined) names.add(keep);
	return [...names].sort();
};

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
					data-action-tone="info"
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

const ALL = "__all";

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
