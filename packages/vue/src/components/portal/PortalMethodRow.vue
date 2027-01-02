<script setup lang="ts">
import {
	type CustomerPortalLabels,
	defaultCustomerPortalLabels,
	fill,
	portalMethodLabel,
} from "@senly/billing-core";
import { Button } from "@senly/ui/vue/button";
import { computed } from "vue";

import { PencilIcon } from "./customer-portal-icons";
import type { CustomerPortalPaymentMethod } from "./customer-portal-types";
import PortalConfirmation from "./PortalConfirmation.vue";
import PortalStatusPill from "./PortalStatusPill.vue";

const props = withDefaults(
	defineProps<{
		method: CustomerPortalPaymentMethod;
		labels: CustomerPortalLabels;
		onUpdate?: (id?: string) => void;
		onMakeDefault?: (id?: string) => void;
		onRemove?: (id?: string) => void;
		busyId?: string;
	}>(),
	{
		onUpdate: undefined,
		onMakeDefault: undefined,
		onRemove: undefined,
		busyId: undefined,
	},
);

const target = computed(
	() => props.method.detail ?? portalMethodLabel(props.method),
);
const manage = computed(
	() =>
		!props.method.isDefault &&
		(props.onMakeDefault !== undefined || props.onRemove !== undefined),
);
</script>

<template>
	<li class="senly-customer-portal__method">
		<span class="senly-customer-portal__method-text">
			<span class="senly-customer-portal__method-label"
				>{{ target
				}}<PortalStatusPill v-if="method.isDefault" tone="neutral">{{
					labels.defaultMethod
				}}</PortalStatusPill></span
			>
			<span
				v-if="method.isDefault && method.currency"
				class="senly-customer-portal__muted"
			>
				{{ fill(labels.defaultMethodNote, { currency: method.currency }) }}
			</span>
		</span>
		<div
			v-if="manage || onUpdate"
			class="senly-customer-portal__method-actions"
		>
			<template v-if="manage">
				<Button
					v-if="onMakeDefault"
					size="sm"
					variant="secondary"
					:disabled="busyId !== undefined && busyId === method.id"
					:aria-busy="
						(busyId !== undefined && busyId === method.id) || undefined
					"
					@click="onMakeDefault(method.id)"
				>
					{{ labels.makeDefault }}
				</Button>
				<PortalConfirmation
					v-if="onRemove"
					:label="labels.removeMethod"
					:target="target"
					:description="
						labels.removeMethodDescription ??
						defaultCustomerPortalLabels.removeMethodDescription
					"
					:dismiss="labels.cancelLabel"
					:disabled="busyId !== undefined && busyId === method.id"
					@confirm="onRemove(method.id)"
				/>
			</template>
			<Button
				v-else
				size="sm"
				variant="info"
				:aria-label="labels.updatePaymentMethod + ' ' + target"
				@click="onUpdate?.(method.id)"
			>
				<PencilIcon />{{ labels.updatePaymentMethod }}
			</Button>
		</div>
	</li>
</template>
