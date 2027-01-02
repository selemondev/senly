<script setup lang="ts">
import {
	type CustomerPortalLabels,
	type CustomerPortalUsageAlert,
	type CustomerPortalUsageAlertInput,
	fill,
	parsePortalAlertPercent,
	type UsageMeter,
} from "@senly/billing-core";
import { Button } from "@senly/ui/vue/button";
import { computed, ref, useId } from "vue";

import { PencilIcon } from "./customer-portal-icons";

const props = defineProps<{
	alerts: CustomerPortalUsageAlert[];
	meters: UsageMeter[];
	email?: string;
	labels: CustomerPortalLabels;
	onAdd?: (input: CustomerPortalUsageAlertInput) => void | Promise<void>;
	onUpdate?: (id: string, percent: number) => void | Promise<void>;
	onDelete?: (id: string) => void | Promise<void>;
}>();

const id = useId();
const limited = computed(() =>
	props.meters.filter((meter) => meter.limit !== undefined),
);
const names = computed(
	() => new Map(props.meters.map((meter) => [meter.id, meter.name])),
);
const editing = ref<string | null>(null);
const draftMeterId = ref<string>("");
const draftPercent = ref<string>("80");
const formError = ref<string | null>(null);
const busy = ref<Set<string>>(new Set());

async function run(key: string, task: () => void | Promise<void>) {
	busy.value = new Set(busy.value).add(key);
	try {
		await task();
	} finally {
		const next = new Set(busy.value);
		next.delete(key);
		busy.value = next;
	}
}

function openNew() {
	editing.value = "new";
	draftMeterId.value = limited.value[0]?.id ?? "";
	draftPercent.value = "80";
	formError.value = null;
}

function openEdit(alert: CustomerPortalUsageAlert) {
	editing.value = alert.id;
	draftMeterId.value = alert.meterId;
	draftPercent.value = String(alert.percent);
	formError.value = null;
}

function close() {
	editing.value = null;
	formError.value = null;
}

function submit(targetId: string) {
	const value = parsePortalAlertPercent(draftPercent.value);
	if (value === null || !draftMeterId.value) {
		formError.value = props.labels.alertPercentInvalid;
		return;
	}
	formError.value = null;
	if (targetId === "new" && props.onAdd) {
		const onAdd = props.onAdd;
		const meterId = draftMeterId.value;
		void run("new", async () => {
			await onAdd({ meterId, percent: value });
			close();
		});
	} else if (props.onUpdate) {
		const onUpdate = props.onUpdate;
		void run(targetId, async () => {
			await onUpdate(targetId, value);
			close();
		});
	}
}
</script>

<template>
	<section class="senly-customer-portal__section" :aria-labelledby="id">
		<div class="senly-customer-portal__section-head">
			<h4 :id="id" class="senly-customer-portal__label">
				{{ labels.usageAlerts }}
			</h4>
			<Button
				v-if="onAdd && limited.length > 0 && editing !== 'new'"
				size="sm"
				@click="openNew"
			>
				{{ labels.addAlert }}
			</Button>
		</div>

		<ul v-if="alerts.length > 0" class="senly-customer-portal__methods">
			<li
				v-for="alert in alerts"
				:key="alert.id"
				class="senly-customer-portal__method"
			>
				<form
					v-if="editing === alert.id && onUpdate"
					class="senly-customer-portal__inline-form"
					novalidate
					@submit.prevent="submit(alert.id)"
				>
					<div class="senly-customer-portal__fields">
						<label class="senly-customer-portal__field">
							<span class="senly-customer-portal__label">{{
								labels.alertMeter
							}}</span>
							<select
								v-model="draftMeterId"
								class="senly-customer-portal__add-method-input"
								disabled
							>
								<option
									v-for="meter in meters"
									:key="meter.id"
									:value="meter.id"
								>
									{{ meter.name }}
								</option>
							</select>
						</label>
						<label class="senly-customer-portal__field">
							<span class="senly-customer-portal__label">{{
								labels.alertPercent
							}}</span>
							<input
								v-model="draftPercent"
								class="senly-customer-portal__add-method-input"
								inputmode="numeric"
								:aria-invalid="formError ? true : undefined"
							/>
						</label>
					</div>
					<p v-if="formError" class="senly-customer-portal__add-method-error">
						{{ formError }}
					</p>
					<div class="senly-customer-portal__form-actions">
						<Button type="button" size="sm" variant="secondary" @click="close">
							{{ labels.cancelLabel }}
						</Button>
						<Button type="submit" size="sm" :pending="busy.has(alert.id)">
							{{ labels.saveAlert }}
						</Button>
					</div>
				</form>
				<template v-else>
					<span class="senly-customer-portal__method-text">
						<span class="senly-customer-portal__method-label">
							{{
								fill(labels.alertAt, {
									meter: names.get(alert.meterId) ?? alert.meterId,
									percent: alert.percent,
								})
							}}
						</span>
						<span v-if="email" class="senly-customer-portal__muted">
							{{ fill(labels.alertEmail, { email }) }}
						</span>
					</span>
					<div class="senly-customer-portal__method-actions">
						<Button
							v-if="onUpdate"
							size="sm"
							variant="info"
							:aria-label="
								labels.editAlert +
								' ' +
								(names.get(alert.meterId) ?? alert.meterId)
							"
							@click="openEdit(alert)"
						>
							<PencilIcon />{{ labels.editAlert }}
						</Button>
						<Button
							v-if="onDelete"
							size="sm"
							variant="destructive-outline"
							:pending="busy.has(`delete:${alert.id}`)"
							@click="void run(`delete:${alert.id}`, () => onDelete!(alert.id))"
						>
							{{ labels.deleteAlert }}
						</Button>
					</div>
				</template>
			</li>
		</ul>
		<p v-else-if="editing !== 'new'" class="senly-customer-portal__empty">
			{{ labels.noAlerts }}
		</p>

		<div
			v-if="editing === 'new' && onAdd"
			class="senly-customer-portal__card senly-customer-portal__form-card"
		>
			<form
				class="senly-customer-portal__inline-form"
				novalidate
				@submit.prevent="submit('new')"
			>
				<div class="senly-customer-portal__fields">
					<label class="senly-customer-portal__field">
						<span class="senly-customer-portal__label">{{
							labels.alertMeter
						}}</span>
						<select
							v-model="draftMeterId"
							class="senly-customer-portal__add-method-input"
						>
							<option
								v-for="meter in limited"
								:key="meter.id"
								:value="meter.id"
							>
								{{ meter.name }}
							</option>
						</select>
					</label>
					<label class="senly-customer-portal__field">
						<span class="senly-customer-portal__label">{{
							labels.alertPercent
						}}</span>
						<input
							v-model="draftPercent"
							class="senly-customer-portal__add-method-input"
							inputmode="numeric"
							:aria-invalid="formError ? true : undefined"
						/>
					</label>
				</div>
				<p v-if="formError" class="senly-customer-portal__add-method-error">
					{{ formError }}
				</p>
				<div class="senly-customer-portal__form-actions">
					<Button type="button" size="sm" variant="secondary" @click="close">
						{{ labels.cancelLabel }}
					</Button>
					<Button type="submit" size="sm" :pending="busy.has('new')">
						{{ labels.saveAlert }}
					</Button>
				</div>
			</form>
		</div>
	</section>
</template>
