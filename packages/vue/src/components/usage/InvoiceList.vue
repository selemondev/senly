<script setup lang="ts">
import {
	defaultInvoiceListLabels,
	INVOICE_DEFAULTS,
	type InvoiceListLabels,
	type InvoiceStatus,
	invoiceStatusLabel,
	type InvoiceSummary as CoreInvoiceSummary,
	invoiceViewLabel,
} from "@senly/billing-core";
import { computed, useId, type VNodeChild } from "vue";

import RenderNode from "../../internal/RenderNode";

export type InvoiceSummary = CoreInvoiceSummary<VNodeChild>;

export type InvoiceListProps = {
	invoices: InvoiceSummary[];
	/** Bound by `@select`; rows only become interactive when a listener exists, as in React. */
	onSelect?: (id: string) => void;
	selectedId?: string;
	emptyLabel?: VNodeChild;
	labels?: Partial<InvoiceListLabels>;
	statusLabels?: Partial<Record<InvoiceStatus, string>>;
};

const props = withDefaults(defineProps<InvoiceListProps>(), {
	emptyLabel: INVOICE_DEFAULTS.emptyLabel,
});

const copy = computed(() => ({ ...defaultInvoiceListLabels, ...props.labels }));
const headingId = useId();

function rowClick(event: MouseEvent, id: string) {
	// The number button already handled its own click.
	if (
		!(event.target instanceof Element) ||
		event.target.closest("button") === null
	) {
		props.onSelect?.(id);
	}
}
</script>

<template>
	<div class="senly-invoices" :data-interactive="onSelect ? '' : undefined">
		<header class="senly-invoices__header">
			<h2 :id="headingId" class="senly-invoices__title">
				{{ copy.caption }}
			</h2>
			<span class="senly-invoices__count">{{ invoices.length }}</span>
		</header>
		<p v-if="invoices.length === 0" class="senly-invoices__empty">
			<RenderNode :node="emptyLabel" />
		</p>
		<div v-else class="senly-invoices__scroll">
			<table class="senly-invoices__table" :aria-labelledby="headingId">
				<thead>
					<tr>
						<th scope="col">{{ copy.number }}</th>
						<th scope="col">{{ copy.status }}</th>
						<th scope="col" class="senly-invoices__amount">
							{{ copy.amount }}
						</th>
					</tr>
				</thead>
				<tbody>
					<tr
						v-for="invoice in invoices"
						:key="invoice.id"
						class="senly-invoices__row"
						:data-selected="invoice.id === selectedId ? '' : undefined"
						@click="onSelect ? rowClick($event, invoice.id) : undefined"
					>
						<td class="senly-invoices__invoice">
							<button
								v-if="onSelect"
								type="button"
								class="senly-invoices__number senly-invoices__open"
								:aria-label="invoiceViewLabel(copy, invoice.number)"
								:aria-current="invoice.id === selectedId ? 'true' : undefined"
								@click="onSelect(invoice.id)"
							>
								{{ invoice.number }}
							</button>
							<span v-else class="senly-invoices__number">{{
								invoice.number
							}}</span>
							<span class="senly-invoices__dates">
								<span>{{ invoice.date }}</span>
								<template v-if="invoice.dueDate !== undefined">
									<span class="senly-invoices__dates-sep" aria-hidden="true">{{
										" · "
									}}</span>
									<span>{{ `${copy.dueDate} ${invoice.dueDate}` }}</span>
								</template>
							</span>
						</td>
						<td>
							<span
								class="senly-invoices__status"
								:data-status="invoice.status"
								>{{ invoiceStatusLabel(invoice.status, statusLabels) }}</span
							>
						</td>
						<td class="senly-invoices__amount">
							<RenderNode :node="invoice.amount" />
						</td>
					</tr>
				</tbody>
			</table>
		</div>
	</div>
</template>
