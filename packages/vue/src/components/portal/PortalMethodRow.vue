<script setup lang="ts">
import {
	type CustomerPortalLabels,
	fill,
	portalMethodLabel,
} from "@senly/billing-core";
import { Button } from "@senly/ui/vue/button";
import { computed } from "vue";

import type { CustomerPortalPaymentMethod } from "./customer-portal-types";
import HoldToConfirm from "./HoldToConfirm.vue";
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
				>{{ method.detail ?? portalMethodLabel(method)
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
				<HoldToConfirm
					v-if="onRemove"
					class="senly-customer-portal__danger"
					tone="destructive"
					:label="labels.removeMethod"
					:hold-label="labels.holdToRemove"
					:hint="labels.holdHint"
					:undo-label="labels.undo"
					:pending-announcement="labels.removePending"
					@confirm="onRemove(method.id)"
				/>
			</template>
			<Button
				v-else
				size="sm"
				variant="secondary"
				@click="onUpdate?.(method.id)"
			>
				{{ labels.updatePaymentMethod }}
			</Button>
		</div>
	</li>
</template>
