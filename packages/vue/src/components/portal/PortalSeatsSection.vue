<script setup lang="ts">
import {
	type CustomerPortalLabels,
	type CustomerPortalSeats,
	defaultCustomerPortalLabels,
	portalSeatInitials,
	portalSeatsLine,
} from "@senly/billing-core";
import { useId } from "vue";

import PortalConfirmation from "./PortalConfirmation.vue";

defineProps<{
	seats: CustomerPortalSeats;
	labels: CustomerPortalLabels;
	onRemove?: (id: string) => void | Promise<void>;
}>();

const id = useId();
</script>

<template>
	<section class="senly-customer-portal__section" :aria-labelledby="id">
		<div class="senly-customer-portal__section-head">
			<h4 :id="id" class="senly-customer-portal__label">
				{{ labels.seats }}
			</h4>
			<span class="senly-customer-portal__muted">
				{{ portalSeatsLine(seats, labels) }}
			</span>
		</div>
		<ul class="senly-customer-portal__methods">
			<li
				v-for="holder in seats.holders"
				:key="holder.id"
				class="senly-customer-portal__method"
			>
				<span class="senly-customer-portal__method-icon">
					<span class="senly-customer-portal__initials" aria-hidden="true">
						{{ portalSeatInitials(holder.name) }}
					</span>
				</span>
				<span class="senly-customer-portal__method-text">
					<span class="senly-customer-portal__method-label">{{
						holder.name
					}}</span>
					<span v-if="holder.detail" class="senly-customer-portal__muted">{{
						holder.detail
					}}</span>
				</span>
				<div
					v-if="onRemove && holder.removable !== false"
					class="senly-customer-portal__method-actions"
				>
					<PortalConfirmation
						:label="labels.removeSeat"
						:target="holder.name"
						:description="
							labels.removeSeatDescription ??
							defaultCustomerPortalLabels.removeSeatDescription
						"
						:dismiss="labels.cancelLabel"
						@confirm="void onRemove(holder.id)"
					/>
				</div>
			</li>
		</ul>
	</section>
</template>
