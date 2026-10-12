<script lang="ts" module>
	import type {
		UsageEvent,
		UsageEventMeter,
		UsageEventSourceKind,
		UsageEventsLabels,
	} from "@senly/billing-core";

	import type { AnimatedNumberFormat } from "../portal/AnimatedNumber.svelte";
	import type { RenderableNode } from "../../internal/RenderNode.svelte";

	export type { UsageEvent, UsageEventMeter, UsageEventSourceKind, UsageEventsLabels };

	export type UsageEventsProps = {
		events: UsageEvent[];
		meters: UsageEventMeter[];
		/** Meter id to show, or `null` for every meter. Bindable. */
		meterFilter?: string | null;
		defaultMeterFilter?: string | null;
		onMeterFilterChange?: (meter: string | null) => void;
		searchable?: boolean;
		search?: string;
		defaultSearch?: string;
		onSearchChange?: (query: string) => void;
		hasMore?: boolean;
		onLoadMore?: () => void;
		loading?: boolean;
		groupByDay?: boolean;
		showEventIds?: boolean;
		/** Reference time for relative labels and day groups. Pass it when rendering on the server. */
		now?: Date | string;
		/** IANA zone for day groups and formatted times, e.g. "Africa/Nairobi". Defaults to the runtime zone. */
		timeZone?: string;
		locales?: string;
		format?: AnimatedNumberFormat;
		description?: RenderableNode;
		labels?: Partial<UsageEventsLabels>;
		class?: string;
	};
</script>

<script lang="ts">
	import {
		createUsageEventFormatters,
		defaultUsageEventsLabels,
		filterUsageEvents,
		groupUsageEventsByDay,
		USAGE_EVENTS_MAX_SEGMENTS,
		usageEventFilterOptions,
		usageEventQuantityLabel,
		usageEventsCountLabel,
		usageEventsNoMatchesLabel,
		usageEventTimeLabel,
	} from "@senly/billing-core";

	import RenderNode from "../../internal/RenderNode.svelte";
	import Button from "../../ui/button.svelte";
	import { cn } from "../../ui/cn.js";
	import Input from "../../ui/input.svelte";
	import SelectContent from "../../ui/select-content.svelte";
	import SelectItem from "../../ui/select-item.svelte";
	import SelectTrigger from "../../ui/select-trigger.svelte";
	import SelectValue from "../../ui/select-value.svelte";
	import Select from "../../ui/select.svelte";
	import AnimatedNumber from "../portal/AnimatedNumber.svelte";
	import UsageEventSourceIcon from "./UsageEventSourceIcon.svelte";

	let {
		events,
		meters,
		defaultMeterFilter = null,
		meterFilter = $bindable(defaultMeterFilter),
		onMeterFilterChange,
		searchable = false,
		defaultSearch = "",
		search = $bindable(defaultSearch),
		onSearchChange,
		hasMore = false,
		onLoadMore,
		loading = false,
		groupByDay = true,
		showEventIds = true,
		now,
		timeZone,
		locales,
		format,
		description,
		labels,
		class: className,
	}: UsageEventsProps = $props();

	const uid = $props.id();
	const headingId = `${uid}-heading`;
	const filterLabelId = `${uid}-filter-label`;
	let heading = $state<HTMLHeadingElement | null>(null);
	// Plain variable: focus tracking must not re-run the effect below, matching React's ref.
	let loadMoreFocused = false;

	const copy = $derived({ ...defaultUsageEventsLabels, ...labels });
	const meter = $derived(meterFilter ?? null);
	const formatters = $derived(createUsageEventFormatters(locales, timeZone, format));
	const meterById = $derived(new Map(meters.map((item) => [item.id, item])));
	const meterName = (id: string) => meterById.get(id)?.name ?? id;

	const result = $derived(
		filterUsageEvents(events, { meter, query: search, searchable }, meterName),
	);
	const visible = $derived(result.visible);
	const filtered = $derived(result.filtered);

	const reference = $derived(now === undefined ? new Date() : new Date(now));
	const groups = $derived(
		groupUsageEventsByDay(visible, reference, groupByDay, formatters, copy),
	);

	const filterOptions = $derived(usageEventFilterOptions(meters, copy.all));
	const filterIndex = $derived(
		Math.max(
			0,
			filterOptions.findIndex((option) => option.id === meter),
		),
	);
	const segmented = $derived(filterOptions.length <= USAGE_EVENTS_MAX_SEGMENTS);

	const status = $derived(
		loading ? copy.loading : usageEventsCountLabel(visible.length, formatters, copy),
	);
	const noMatches = $derived(
		usageEventsNoMatchesLabel({ meter, query: search, searchable }, meterName, copy),
	);
	const showFooter = $derived(onLoadMore !== undefined && (hasMore || loading));
	const columns = $derived(showEventIds ? 5 : 4);

	// The button unmounts once the last page lands; keep keyboard focus in the list instead of on <body>.
	$effect(() => {
		if (showFooter || !loadMoreFocused) return;
		loadMoreFocused = false;
		if (document.activeElement === document.body) heading?.focus();
	});

	function setMeter(next: string | null) {
		if (Object.is(next, meter)) return;
		meterFilter = next;
		onMeterFilterChange?.(next);
	}

	function setQuery(next: string) {
		if (Object.is(next, search)) return;
		search = next;
		onSearchChange?.(next);
	}

	function clearFilters() {
		setMeter(null);
		setQuery("");
	}
</script>

<section aria-labelledby={headingId} class={cn("senly-usage-events", className)}>
	<header class="senly-usage-events__header">
		<div class="senly-usage-events__heading">
			<div class="senly-usage-events__title-row">
				<h2 bind:this={heading} id={headingId} tabindex="-1" class="senly-usage-events__title">
					{copy.title}
				</h2>
				<span class="senly-usage-events__count" aria-hidden="true">
					<AnimatedNumber value={visible.length} {locales} />
				</span>
			</div>
			{#if description}
				<p class="senly-usage-events__description"><RenderNode node={description} /></p>
			{/if}
		</div>
		{#if events.length > 0 || filtered}
			<div class="senly-usage-events__toolbar">
				{#if searchable}
					<div class="senly-usage-events__search">
						<Input
							type="search"
							placeholder={copy.search}
							aria-label={copy.search}
							spellcheck="false"
							value={search}
							oninput={(event) => setQuery(event.currentTarget.value)}
						/>
					</div>
				{/if}
				{#if meters.length > 1 && segmented}
					<div
						role="group"
						aria-label={copy.filter}
						class="senly-usage-events__filter"
						style:--senly-usage-events-segments={filterOptions.length}
						style:--senly-usage-events-segment={filterIndex}
					>
						<span aria-hidden="true" class="senly-usage-events__filter-thumb"></span>
						{#each filterOptions as option (option.id ?? "all")}
							<button
								type="button"
								class="senly-usage-events__filter-item"
								aria-pressed={option.id === meter}
								title={option.label}
								onclick={() => setMeter(option.id)}>{option.label}</button
							>
						{/each}
					</div>
				{/if}
				{#if meters.length > 1 && !segmented}
					<span id={filterLabelId} class="senly-usage-events__sr-only">{copy.filter}</span>
					<Select value={meter ?? ""} onValueChange={(next) => setMeter(next ? next : null)}>
						<SelectTrigger aria-labelledby={filterLabelId} class="senly-usage-events__select">
							<SelectValue>
								{#snippet children(value)}{value === "" ? copy.all : meterName(value)}{/snippet}
							</SelectValue>
						</SelectTrigger>
						<SelectContent>
							{#each filterOptions as option (option.id ?? "all")}
								<SelectItem value={option.id ?? ""} label={option.label}>{option.label}</SelectItem>
							{/each}
						</SelectContent>
					</Select>
				{/if}
			</div>
		{/if}
	</header>

	{#if visible.length === 0 && filtered}
		<div class="senly-usage-events__empty">
			<p class="senly-usage-events__empty-title">{noMatches}</p>
			<Button variant="outline" size="sm" onclick={clearFilters}>{copy.clearFilters}</Button>
		</div>
	{:else if events.length === 0}
		<div class="senly-usage-events__empty">
			<p class="senly-usage-events__empty-title">{copy.empty}</p>
			<p class="senly-usage-events__empty-body">{copy.emptyDescription}</p>
		</div>
	{:else}
		<table
			class="senly-usage-events__table"
			aria-labelledby={headingId}
			aria-busy={loading || undefined}
			data-ids={showEventIds ? "" : undefined}
		>
			<thead class="senly-usage-events__head">
				<tr>
					<th scope="col">{copy.meter}</th>
					<th scope="col">{copy.source}</th>
					{#if showEventIds}
						<th scope="col">{copy.eventId}</th>
					{/if}
					<th scope="col">{copy.time}</th>
					<th scope="col" class="senly-usage-events__quantity">{copy.quantity}</th>
				</tr>
			</thead>
			{#each groups as group (group.key)}
				<tbody>
					{#if groupByDay}
						<tr class="senly-usage-events__day">
							<th scope="rowgroup" colspan={columns}>{group.label}</th>
						</tr>
					{/if}
					{#each group.events as event (event.id)}
						<tr class="senly-usage-events__row">
							<td class="senly-usage-events__meter" title={meterName(event.meter)}>{meterName(event.meter)}</td>
							<td class="senly-usage-events__source">
								<span class="senly-usage-events__source-inner"
									>{#if event.sourceKind}<UsageEventSourceIcon
											kind={event.sourceKind}
										/>{/if}<span class="senly-usage-events__truncate" title={event.source}
										>{event.source}</span
									></span
								>
							</td>
							{#if showEventIds}
								<td class="senly-usage-events__id">
									<span class="senly-usage-events__truncate" title={event.id} translate="no"
										>{event.id}</span
									>
								</td>
							{/if}
							<td class="senly-usage-events__time">
								<time
									datetime={event.timestamp}
									title={formatters.full.format(new Date(event.timestamp))}
									>{usageEventTimeLabel(event, reference, groupByDay, formatters, copy)}</time
								>
							</td>
							<td class="senly-usage-events__quantity"
								>{usageEventQuantityLabel(event, meterById.get(event.meter), formatters.number)}</td
							>
						</tr>
					{/each}
				</tbody>
			{/each}
		</table>
	{/if}

	{#if showFooter}
		<footer class="senly-usage-events__footer">
			<Button
				variant="outline"
				size="sm"
				disabled={loading}
				focusableWhenDisabled
				onclick={onLoadMore}
				onfocus={() => {
					loadMoreFocused = true;
				}}
				onblur={(event) => {
					if (event.relatedTarget !== null) loadMoreFocused = false;
				}}
			>
				{#if loading}<span class="senly-usage-events__spinner" aria-hidden="true"></span>{/if}{copy.loadMore}
			</Button>
		</footer>
	{/if}

	<p role="status" class="senly-usage-events__sr-only">{status}</p>
</section>
