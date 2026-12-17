<script setup lang="ts">
import {
	type CustomerPortalAccount,
	type CustomerPortalAccountErrors,
	type CustomerPortalAccountUpdate,
	type CustomerPortalLabels,
	validatePortalAccount,
} from "@senly/billing-core";
import { Button } from "@senly/ui/vue/button";
import { computed, reactive, ref, useId, watch } from "vue";

const props = defineProps<{
	account: CustomerPortalAccount;
	labels: CustomerPortalLabels;
	onSave?: (update: CustomerPortalAccountUpdate) => void | Promise<void>;
}>();

const id = useId();
const draft = reactive<CustomerPortalAccountUpdate>({
	firstName: props.account.firstName,
	lastName: props.account.lastName,
	phone: props.account.phone ?? "",
});
const errors = ref<CustomerPortalAccountErrors>({});
const saving = ref(false);
const saved = ref(false);

watch(
	() => [props.account.firstName, props.account.lastName, props.account.phone],
	([firstName, lastName, phone]) => {
		draft.firstName = firstName ?? "";
		draft.lastName = lastName ?? "";
		draft.phone = phone ?? "";
	},
);

const dirty = computed(
	() =>
		draft.firstName !== props.account.firstName ||
		draft.lastName !== props.account.lastName ||
		draft.phone !== (props.account.phone ?? ""),
);

function onInput() {
	saved.value = false;
}

function discard() {
	draft.firstName = props.account.firstName;
	draft.lastName = props.account.lastName;
	draft.phone = props.account.phone ?? "";
	errors.value = {};
}

function submit() {
	if (!props.onSave || !dirty.value || saving.value) return;
	const payload: CustomerPortalAccountUpdate = {
		firstName: draft.firstName,
		lastName: draft.lastName,
		phone: draft.phone,
	};
	const next = validatePortalAccount(payload, props.labels);
	errors.value = next;
	if (Object.keys(next).length > 0) return;
	saving.value = true;
	void Promise.resolve(props.onSave(payload))
		.then(() => {
			saved.value = true;
		})
		.finally(() => {
			saving.value = false;
		});
}
</script>

<template>
	<form
		class="senly-customer-portal__section senly-customer-portal__account"
		novalidate
		@submit.prevent="submit"
	>
		<div class="senly-customer-portal__fields">
			<label class="senly-customer-portal__field">
				<span class="senly-customer-portal__label">{{ labels.firstName }}</span>
				<input
					v-model="draft.firstName"
					class="senly-customer-portal__add-method-input"
					type="text"
					autocomplete="given-name"
					:readonly="!onSave"
					:aria-invalid="errors.firstName ? true : undefined"
					:aria-describedby="
						errors.firstName ? `${id}-firstName-error` : undefined
					"
					@input="onInput"
				/>
				<span
					v-if="errors.firstName"
					:id="`${id}-firstName-error`"
					class="senly-customer-portal__add-method-error"
				>
					{{ errors.firstName }}
				</span>
			</label>
			<label class="senly-customer-portal__field">
				<span class="senly-customer-portal__label">{{ labels.lastName }}</span>
				<input
					v-model="draft.lastName"
					class="senly-customer-portal__add-method-input"
					type="text"
					autocomplete="family-name"
					:readonly="!onSave"
					@input="onInput"
				/>
			</label>
		</div>

		<label class="senly-customer-portal__field">
			<span class="senly-customer-portal__label">{{
				labels.billingPhone
			}}</span>
			<input
				v-model="draft.phone"
				class="senly-customer-portal__add-method-input"
				type="tel"
				autocomplete="tel"
				:readonly="!onSave"
				:aria-invalid="errors.phone ? true : undefined"
				:aria-describedby="errors.phone ? `${id}-phone-error` : undefined"
				@input="onInput"
			/>
			<span
				v-if="errors.phone"
				:id="`${id}-phone-error`"
				class="senly-customer-portal__add-method-error"
			>
				{{ errors.phone }}
			</span>
		</label>

		<div class="senly-customer-portal__field">
			<span class="senly-customer-portal__label">{{
				labels.billingEmail
			}}</span>
			<span class="senly-customer-portal__readonly">{{ account.email }}</span>
			<span class="senly-customer-portal__muted">{{
				labels.accountEmailNote
			}}</span>
		</div>

		<div v-if="onSave" class="senly-customer-portal__form-actions">
			<span
				v-if="saved && !dirty"
				role="status"
				class="senly-customer-portal__muted"
			>
				{{ labels.detailsSaved }}
			</span>
			<Button
				type="button"
				size="sm"
				variant="secondary"
				:disabled="!dirty || saving"
				@click="discard"
			>
				{{ labels.discardChanges }}
			</Button>
			<Button type="submit" size="sm" :disabled="!dirty" :pending="saving">
				{{ labels.saveDetails }}
			</Button>
		</div>
	</form>
</template>
