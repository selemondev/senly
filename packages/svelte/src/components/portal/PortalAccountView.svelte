<script lang="ts">
	import {
		type CustomerPortalAccount,
		type CustomerPortalAccountErrors,
		type CustomerPortalAccountUpdate,
		type CustomerPortalLabels,
		validatePortalAccount,
	} from "@senly/billing-core";
	import { Button } from "@senly/ui/svelte/button";
	import { untrack } from "svelte";

	let {
		account,
		labels,
		onSave,
	}: {
		account: CustomerPortalAccount;
		labels: CustomerPortalLabels;
		onSave?: (update: CustomerPortalAccountUpdate) => void | Promise<void>;
	} = $props();

	const id = $props.id();
	const initial = $derived<CustomerPortalAccountUpdate>({
		firstName: account.firstName,
		lastName: account.lastName,
		phone: account.phone ?? "",
	});

	let draft = $state<CustomerPortalAccountUpdate>(
		untrack(() => ({
			firstName: account.firstName,
			lastName: account.lastName,
			phone: account.phone ?? "",
		})),
	);
	let errors = $state<CustomerPortalAccountErrors>({});
	let saving = $state(false);
	let saved = $state(false);

	$effect(() => {
		draft = {
			firstName: account.firstName,
			lastName: account.lastName,
			phone: account.phone ?? "",
		};
	});

	const dirty = $derived(
		draft.firstName !== initial.firstName ||
			draft.lastName !== initial.lastName ||
			draft.phone !== initial.phone,
	);

	function updateField(key: keyof CustomerPortalAccountUpdate, value: string) {
		saved = false;
		draft = { ...draft, [key]: value };
	}

	function discard() {
		draft = { ...initial };
		errors = {};
	}

	function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!onSave || !dirty || saving) return;
		const next = validatePortalAccount(draft, labels);
		errors = next;
		if (Object.keys(next).length > 0) return;
		saving = true;
		void Promise.resolve(onSave(draft))
			.then(() => {
				saved = true;
			})
			.finally(() => {
				saving = false;
			});
	}
</script>

<form
	class="senly-customer-portal__section senly-customer-portal__account"
	novalidate
	onsubmit={submit}
>
	<div class="senly-customer-portal__fields">
		<label class="senly-customer-portal__field">
			<span class="senly-customer-portal__label">{labels.firstName}</span>
			<input
				class="senly-customer-portal__add-method-input"
				type="text"
				autocomplete="given-name"
				value={draft.firstName}
				readonly={!onSave}
				aria-invalid={errors.firstName ? true : undefined}
				aria-describedby={errors.firstName ? `${id}-firstName-error` : undefined}
				oninput={(event) => updateField("firstName", event.currentTarget.value)}
			/>
			{#if errors.firstName}
				<span id={`${id}-firstName-error`} class="senly-customer-portal__add-method-error">
					{errors.firstName}
				</span>
			{/if}
		</label>

		<label class="senly-customer-portal__field">
			<span class="senly-customer-portal__label">{labels.lastName}</span>
			<input
				class="senly-customer-portal__add-method-input"
				type="text"
				autocomplete="family-name"
				value={draft.lastName}
				readonly={!onSave}
				oninput={(event) => updateField("lastName", event.currentTarget.value)}
			/>
		</label>
	</div>

	<label class="senly-customer-portal__field">
		<span class="senly-customer-portal__label">{labels.billingPhone}</span>
		<input
			class="senly-customer-portal__add-method-input"
			type="tel"
			autocomplete="tel"
			value={draft.phone}
			readonly={!onSave}
			aria-invalid={errors.phone ? true : undefined}
			aria-describedby={errors.phone ? `${id}-phone-error` : undefined}
			oninput={(event) => updateField("phone", event.currentTarget.value)}
		/>
		{#if errors.phone}
			<span id={`${id}-phone-error`} class="senly-customer-portal__add-method-error">
				{errors.phone}
			</span>
		{/if}
	</label>

	<div class="senly-customer-portal__field">
		<span class="senly-customer-portal__label">{labels.billingEmail}</span>
		<span class="senly-customer-portal__readonly">{account.email}</span>
		<span class="senly-customer-portal__muted">{labels.accountEmailNote}</span>
	</div>

	{#if onSave}
		<div class="senly-customer-portal__form-actions">
			{#if saved && !dirty}
				<span role="status" class="senly-customer-portal__muted">{labels.detailsSaved}</span>
			{/if}
			<Button
				type="button"
				size="sm"
				variant="secondary"
				disabled={!dirty || saving}
				onclick={discard}
			>
				{labels.discardChanges}
			</Button>
			<Button type="submit" size="sm" disabled={!dirty} pending={saving}>
				{labels.saveDetails}
			</Button>
		</div>
	{/if}
</form>
