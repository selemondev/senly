<script setup lang="ts">
import {
	type AnimatedNumberFormat,
	createUsageEventFormatters,
	defaultUsageEventsLabels,
	filterUsageEvents,
	groupUsageEventsByDay,
	type UsageEvent,
	type UsageEventMeter,
	type UsageEventsLabels,
	USAGE_EVENTS_MAX_SEGMENTS,
	usageEventFilterOptions,
	usageEventQuantityLabel,
	usageEventsCountLabel,
	usageEventsNoMatchesLabel,
	usageEventTimeLabel,
} from "@senly/billing-core";
import { type AcceptableValue, SelectRoot } from "reka-ui";
import { computed, ref, useId, type VNodeChild, watch } from "vue";

import RenderNode from "../../internal/RenderNode";
import Button from "../../ui/Button.vue";
import Input from "../../ui/Input.vue";
import SelectContent from "../../ui/SelectContent.vue";
import SelectItem from "../../ui/SelectItem.vue";
import SelectTrigger from "../../ui/SelectTrigger.vue";
import SelectValue from "../../ui/SelectValue.vue";
import AnimatedNumber from "../portal/AnimatedNumber.vue";

export type UsageEventsProps = {
	events: UsageEvent[];
	meters: UsageEventMeter[];
	/** Meter id to show, or `null` for every meter. Controlled (`v-model:meterFilter`) when set. */
	meterFilter?: string | null;
	defaultMeterFilter?: string | null;
	searchable?: boolean;
	/** Controlled query (`v-model:search`) when set. */
	search?: string;
	defaultSearch?: string;
	hasMore?: boolean;
	/** Bound by `@load-more`; the footer button only shows when a listener exists, as in React. */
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
	description?: VNodeChild;
	labels?: Partial<UsageEventsLabels>;
};

const props = withDefaults(defineProps<UsageEventsProps>(), {
	meterFilter: undefined,
	defaultMeterFilter: null,
	search: undefined,
	searchable: false,
	defaultSearch: "",
	hasMore: false,
	loading: false,
	groupByDay: true,
	showEventIds: true,
	description: undefined,
});

const emit = defineEmits<{
	"update:meterFilter": [meter: string | null];
	"meter-filter-change": [meter: string | null];
	"update:search": [query: string];
	"search-change": [query: string];
}>();

const copy = computed(() => ({ ...defaultUsageEventsLabels, ...props.labels }));
const headingId = useId();
const filterLabelId = useId();
const heading = ref<HTMLHeadingElement>();
let loadMoreFocused = false;

const uncontrolledMeter = ref(props.defaultMeterFilter);
const uncontrolledQuery = ref(props.defaultSearch);
const meter = computed(() =>
	props.meterFilter === undefined ? uncontrolledMeter.value : props.meterFilter,
);
const query = computed(() => props.search ?? uncontrolledQuery.value);

function setMeter(next: string | null) {
	if (Object.is(next, meter.value)) return;
	if (props.meterFilter === undefined) uncontrolledMeter.value = next;
	emit("update:meterFilter", next);
	emit("meter-filter-change", next);
}

function setQuery(next: string) {
	if (next === query.value) return;
	if (props.search === undefined) uncontrolledQuery.value = next;
	emit("update:search", next);
	emit("search-change", next);
}

const formatters = computed(() =>
	createUsageEventFormatters(props.locales, props.timeZone, props.format),
);
const meterById = computed(
	() => new Map(props.meters.map((item) => [item.id, item])),
);
const meterName = (id: string) => meterById.value.get(id)?.name ?? id;

const result = computed(() =>
	filterUsageEvents(
		props.events,
		{ meter: meter.value, query: query.value, searchable: props.searchable },
		meterName,
	),
);
const reference = computed(() =>
	props.now === undefined ? new Date() : new Date(props.now),
);
const groups = computed(() =>
	groupUsageEventsByDay(
		result.value.visible,
		reference.value,
		props.groupByDay,
		formatters.value,
		copy.value,
	),
);

const filterOptions = computed(() =>
	usageEventFilterOptions(props.meters, copy.value.all),
);
const segmented = computed(
	() => filterOptions.value.length <= USAGE_EVENTS_MAX_SEGMENTS,
);
const filterStyle = computed(() => ({
	"--senly-usage-events-segments": filterOptions.value.length,
	"--senly-usage-events-segment": Math.max(
		0,
		filterOptions.value.findIndex((option) => option.id === meter.value),
	),
}));

// reka-ui reserves "" for a cleared select, so "all" and meter ids get their own prefixes.
const selectValue = (id: string | null) =>
	id === null ? "all" : `meter:${id}`;

function selectMeter(value: AcceptableValue) {
	const option = filterOptions.value.find(
		(item) => selectValue(item.id) === value,
	);
	if (option) setMeter(option.id);
}

const status = computed(() =>
	props.loading
		? copy.value.loading
		: usageEventsCountLabel(
				result.value.visible.length,
				formatters.value,
				copy.value,
			),
);
const noMatches = computed(() =>
	usageEventsNoMatchesLabel(
		{ meter: meter.value, query: query.value, searchable: props.searchable },
		meterName,
		copy.value,
	),
);
const showFooter = computed(
	() => props.onLoadMore !== undefined && (props.hasMore || props.loading),
);
const columns = computed(() => (props.showEventIds ? 5 : 4));

// The button unmounts once the last page lands; keep keyboard focus in the list instead of on <body>.
watch(
	showFooter,
	(show) => {
		if (show || !loadMoreFocused) return;
		loadMoreFocused = false;
		if (document.activeElement === document.body) heading.value?.focus();
	},
	{ flush: "post" },
);

function loadMoreFocus() {
	loadMoreFocused = true;
}

function loadMoreBlur(event: FocusEvent) {
	if (event.relatedTarget !== null) loadMoreFocused = false;
}

function clearFilters() {
	setMeter(null);
	setQuery("");
}
</script>

<template>
	<section :aria-labelledby="headingId" class="senly-usage-events">
		<header class="senly-usage-events__header">
			<div class="senly-usage-events__heading">
				<div class="senly-usage-events__title-row">
					<h2
						:id="headingId"
						ref="heading"
						tabindex="-1"
						class="senly-usage-events__title"
					>
						{{ copy.title }}
					</h2>
					<span class="senly-usage-events__count" aria-hidden="true">
						<AnimatedNumber :value="result.visible.length" :locales="locales" />
					</span>
				</div>
				<p v-if="description" class="senly-usage-events__description">
					<RenderNode :node="description" />
				</p>
			</div>
			<div
				v-if="events.length > 0 || result.filtered"
				class="senly-usage-events__toolbar"
			>
				<div v-if="searchable" class="senly-usage-events__search">
					<Input
						type="search"
						:placeholder="copy.search"
						:aria-label="copy.search"
						:spellcheck="false"
						:model-value="query"
						@update:model-value="setQuery(String($event ?? ''))"
					/>
				</div>
				<div
					v-if="meters.length > 1 && segmented"
					role="group"
					:aria-label="copy.filter"
					class="senly-usage-events__filter"
					:style="filterStyle"
				>
					<span aria-hidden="true" class="senly-usage-events__filter-thumb" />
					<button
						v-for="option in filterOptions"
						:key="option.id ?? 'all'"
						type="button"
						class="senly-usage-events__filter-item"
						:aria-pressed="option.id === meter"
						:title="option.label"
						@click="setMeter(option.id)"
					>
						{{ option.label }}
					</button>
				</div>
				<template v-if="meters.length > 1 && !segmented">
					<span :id="filterLabelId" class="senly-usage-events__sr-only">{{
						copy.filter
					}}</span>
					<SelectRoot
						:model-value="selectValue(meter)"
						@update:model-value="selectMeter"
					>
						<SelectTrigger
							:aria-labelledby="filterLabelId"
							class="senly-usage-events__select"
						>
							<SelectValue>{{
								meter === null ? copy.all : meterName(meter)
							}}</SelectValue>
						</SelectTrigger>
						<SelectContent>
							<SelectItem
								v-for="option in filterOptions"
								:key="option.id ?? 'all'"
								:value="selectValue(option.id)"
							>
								{{ option.label }}
							</SelectItem>
						</SelectContent>
					</SelectRoot>
				</template>
			</div>
		</header>

		<div
			v-if="result.visible.length === 0 && result.filtered"
			class="senly-usage-events__empty"
		>
			<p class="senly-usage-events__empty-title">{{ noMatches }}</p>
			<Button variant="outline" size="sm" @click="clearFilters">
				{{ copy.clearFilters }}
			</Button>
		</div>
		<div v-else-if="events.length === 0" class="senly-usage-events__empty">
			<p class="senly-usage-events__empty-title">{{ copy.empty }}</p>
			<p class="senly-usage-events__empty-body">
				{{ copy.emptyDescription }}
			</p>
		</div>
		<table
			v-else
			class="senly-usage-events__table"
			:aria-labelledby="headingId"
			:aria-busy="loading || undefined"
			:data-ids="showEventIds ? '' : undefined"
		>
			<thead class="senly-usage-events__head">
				<tr>
					<th scope="col">{{ copy.meter }}</th>
					<th scope="col">{{ copy.source }}</th>
					<th v-if="showEventIds" scope="col">{{ copy.eventId }}</th>
					<th scope="col">{{ copy.time }}</th>
					<th scope="col" class="senly-usage-events__quantity">
						{{ copy.quantity }}
					</th>
				</tr>
			</thead>
			<tbody v-for="group in groups" :key="group.key">
				<tr v-if="groupByDay" class="senly-usage-events__day">
					<th scope="rowgroup" :colspan="columns">{{ group.label }}</th>
				</tr>
				<tr
					v-for="event in group.events"
					:key="event.id"
					class="senly-usage-events__row"
				>
					<td class="senly-usage-events__meter" :title="meterName(event.meter)">
						{{ meterName(event.meter) }}
					</td>
					<td class="senly-usage-events__source">
						<span class="senly-usage-events__source-inner">
							<svg
								v-if="event.sourceKind"
								class="senly-usage-events__source-icon"
								viewBox="0 0 16 16"
								fill="none"
								stroke="currentColor"
								stroke-width="1.25"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<template v-if="event.sourceKind === 'api'">
									<circle cx="5.5" cy="10.5" r="2.5" />
									<path d="m7.3 8.7 5.2-5.2M10.5 5.5l1.5 1.5M12 4l1 1" />
								</template>
								<template v-else-if="event.sourceKind === 'dashboard'">
									<rect x="2" y="3" width="12" height="8.5" rx="1.5" />
									<path d="M5.5 13.5h5M8 11.5v2" />
								</template>
								<template v-else-if="event.sourceKind === 'webhook'">
									<path d="M6.2 4.6a2.4 2.4 0 1 1 3.7 2l1.6 2.9" />
									<path d="M4.1 8.4 2.6 11a2.4 2.4 0 1 0 4.2 2.2h3.3" />
									<path d="M12.6 13.2a2.4 2.4 0 1 0-1.1-4.5" />
								</template>
								<template v-else>
									<circle cx="8" cy="8" r="2" />
									<path
										d="M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M3.8 3.8l1 1M11.2 11.2l1 1M3.8 12.2l1-1M11.2 4.8l1-1"
									/>
								</template>
							</svg>
							<span
								class="senly-usage-events__truncate"
								:title="event.source"
								>{{ event.source }}</span
							>
						</span>
					</td>
					<td v-if="showEventIds" class="senly-usage-events__id">
						<span
							class="senly-usage-events__truncate"
							:title="event.id"
							translate="no"
							>{{ event.id }}</span
						>
					</td>
					<td class="senly-usage-events__time">
						<time
							:datetime="event.timestamp"
							:title="formatters.full.format(new Date(event.timestamp))"
							>{{
								usageEventTimeLabel(
									event,
									reference,
									groupByDay,
									formatters,
									copy,
								)
							}}</time
						>
					</td>
					<td class="senly-usage-events__quantity">
						{{
							usageEventQuantityLabel(
								event,
								meterById.get(event.meter),
								formatters.number,
							)
						}}
					</td>
				</tr>
			</tbody>
		</table>

		<footer v-if="showFooter" class="senly-usage-events__footer">
			<Button
				variant="outline"
				size="sm"
				:disabled="loading"
				focusable-when-disabled
				@click="onLoadMore?.()"
				@focus="loadMoreFocus"
				@blur="loadMoreBlur"
			>
				<span
					v-if="loading"
					class="senly-usage-events__spinner"
					aria-hidden="true"
				/>{{ copy.loadMore }}
			</Button>
		</footer>

		<p role="status" class="senly-usage-events__sr-only">{{ status }}</p>
	</section>
</template>
