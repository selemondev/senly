<script setup lang="ts">
import {
	type CustomerPortalLabels,
	portalPlanFeatures,
} from "@senly/billing-core";
import { computed, ref, useId } from "vue";

import { CheckIcon, ChevronIcon, MinusIcon } from "./customer-portal-icons";
import type { CustomerPortalPlan } from "./customer-portal-types";

const props = defineProps<{
	plans: CustomerPortalPlan[];
	currentId?: string;
	labels: CustomerPortalLabels;
}>();

const open = ref(true);
const bodyId = useId();
const features = computed(() => portalPlanFeatures(props.plans));
</script>

<template>
	<div
		v-if="features.length > 0"
		class="senly-customer-portal__compare"
		:data-open="open ? '' : undefined"
	>
		<button
			type="button"
			class="senly-customer-portal__compare-toggle"
			:aria-expanded="open"
			:aria-controls="bodyId"
			@click="open = !open"
		>
			{{ labels.comparePlans }}<ChevronIcon />
		</button>
		<div
			:id="bodyId"
			class="senly-customer-portal__compare-body"
			:inert="!open"
		>
			<div class="senly-customer-portal__compare-inner">
				<table class="senly-customer-portal__matrix">
					<thead>
						<tr>
							<th scope="col">
								<span class="senly-customer-portal__sr-only">{{
									labels.feature
								}}</span>
							</th>
							<th
								v-for="plan in plans"
								:key="plan.id"
								scope="col"
								:data-current="plan.id === currentId ? '' : undefined"
							>
								<span class="senly-customer-portal__matrix-plan">{{
									plan.name
								}}</span>
								<span
									v-if="plan.id === currentId"
									class="senly-customer-portal__matrix-current"
									>{{ labels.currentPlanBadge }}</span
								>
							</th>
						</tr>
					</thead>
					<tbody>
						<tr v-for="feature in features" :key="feature">
							<th scope="row">{{ feature }}</th>
							<td
								v-for="plan in plans"
								:key="plan.id"
								:data-included="
									plan.features.includes(feature) ? '' : undefined
								"
								:data-current="plan.id === currentId ? '' : undefined"
							>
								<CheckIcon v-if="plan.features.includes(feature)" />
								<MinusIcon v-else />
								<span class="senly-customer-portal__sr-only">{{
									plan.features.includes(feature)
										? labels.included
										: labels.notIncluded
								}}</span>
							</td>
						</tr>
					</tbody>
				</table>
			</div>
		</div>
	</div>
</template>
