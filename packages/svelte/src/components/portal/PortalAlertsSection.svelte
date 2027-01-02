<script lang="ts">
	import {
		type CustomerPortalLabels,
		type CustomerPortalUsageAlert,
		type CustomerPortalUsageAlertInput,
		type UsageMeter,
		fill,
		parsePortalAlertPercent,
	} from "@senly/billing-core";
	import { Button } from "@senly/ui/svelte/button";

	import PortalIcon from "./PortalIcon.svelte";

	let {
		alerts,
		meters,
		email,
		labels,
		onAdd,
		onUpdate,
		onDelete,
	}: {
		alerts: CustomerPortalUsageAlert[];
		meters: UsageMeter[];
		email?: string;
		labels: CustomerPortalLabels;
		onAdd?: (input: CustomerPortalUsageAlertInput) => void | Promise<void>;
		onUpdate?: (id: string, percent: number) => void | Promise<void>;
		onDelete?: (id: string) => void | Promise<void>;
	} = $props();

	const id = $props.id();
	const limited = $derived(meters.filter((meter) => meter.limit !== undefined));
	const names = $derived(new Map(meters.map((meter) => [meter.id, meter.name])));

	let editing = $state<string | null>(null);
	let busy = $state<ReadonlySet<string>>(new Set());
	let draftMeterId = $state<string>("");
	let draftPercent = $state<string>("80");
	let formError = $state<string | null>(null);
	let percentInput = $state<HTMLInputElement | null>(null);

	async function run(key: string, task: () => void | Promise<void>) {
		const next = new Set(busy);
		next.add(key);
		busy = next;
		try {
			await task();
		} finally {
			const done = new Set(busy);
			done.delete(key);
			busy = done;
		}
	}

	function openNew() {
		draftMeterId = limited[0]?.id ?? "";
		draftPercent = "80";
		formError = null;
		editing = "new";
	}

	function openEdit(alert: CustomerPortalUsageAlert) {
		draftMeterId = alert.meterId;
		draftPercent = String(alert.percent);
		formError = null;
		editing = alert.id;
	}

	function close() {
		editing = null;
		formError = null;
	}

	function submitForm(event: SubmitEvent, mode: "new" | string) {
		event.preventDefault();
		const value = parsePortalAlertPercent(draftPercent);
		if (value === null || !draftMeterId) {
			formError = labels.alertPercentInvalid;
			percentInput?.focus({ preventScroll: true });
			return;
		}
		formError = null;
		if (mode === "new" && onAdd) {
			const meterId = draftMeterId;
			void run("new", async () => {
				await onAdd({ meterId, percent: value });
				close();
			});
		} else if (mode !== "new" && onUpdate) {
			void run(mode, async () => {
				await onUpdate(mode, value);
				close();
			});
		}
	}
</script>

{#snippet alertForm(mode: "new" | string, options: UsageMeter[], locked: boolean)}
	<form
		class="senly-customer-portal__inline-form"
		novalidate
		onsubmit={(event) => submitForm(event, mode)}
	>
		<div class="senly-customer-portal__fields">
			<label class="senly-customer-portal__field">
				<span class="senly-customer-portal__label">{labels.alertMeter}</span>
				<select
					bind:value={draftMeterId}
					class="senly-customer-portal__add-method-input"
					disabled={locked}
				>
					{#each options as meter (meter.id)}
						<option value={meter.id}>{meter.name}</option>
					{/each}
				</select>
			</label>
			<label class="senly-customer-portal__field">
				<span class="senly-customer-portal__label">{labels.alertPercent}</span>
				<input
					bind:this={percentInput}
					bind:value={draftPercent}
					class="senly-customer-portal__add-method-input"
					inputmode="numeric"
					aria-invalid={formError ? true : undefined}
					aria-describedby={formError ? `${id}-alert-error` : undefined}
				/>
			</label>
		</div>
		{#if formError}
			<p id={`${id}-alert-error`} class="senly-customer-portal__add-method-error">
				{formError}
			</p>
		{/if}
		<div class="senly-customer-portal__form-actions">
			<Button type="button" size="sm" variant="secondary" onclick={close}>
				{labels.cancelLabel}
			</Button>
			<Button type="submit" size="sm" pending={busy.has(mode)}>
				{labels.saveAlert}
			</Button>
		</div>
	</form>
{/snippet}

<section class="senly-customer-portal__section" aria-labelledby={`${id}-alerts`}>
	<div class="senly-customer-portal__section-head">
		<h4 id={`${id}-alerts`} class="senly-customer-portal__label">{labels.usageAlerts}</h4>
		{#if onAdd && limited.length > 0 && editing !== "new"}
			<Button size="sm" onclick={openNew}>
				{labels.addAlert}
			</Button>
		{/if}
	</div>

	{#if alerts.length > 0}
		<ul class="senly-customer-portal__methods">
			{#each alerts as alert (alert.id)}
				{#if editing === alert.id && onUpdate}
					<li class="senly-customer-portal__method">
						{@render alertForm(alert.id, meters, true)}
					</li>
				{:else}
					<li class="senly-customer-portal__method">
						<span class="senly-customer-portal__method-text">
							<span class="senly-customer-portal__method-label">
								{fill(labels.alertAt, {
									meter: names.get(alert.meterId) ?? alert.meterId,
									percent: alert.percent,
								})}
							</span>
							{#if email}
								<span class="senly-customer-portal__muted">
									{fill(labels.alertEmail, { email })}
								</span>
							{/if}
						</span>
						{#if onUpdate || onDelete}
							<div class="senly-customer-portal__method-actions">
								{#if onUpdate}
									<Button
										size="sm"
										variant="info"
										aria-label={labels.editAlert + " " + (names.get(alert.meterId) ?? alert.meterId)}
										onclick={() => openEdit(alert)}
									>
										<PortalIcon name="pencil" />
										{labels.editAlert}
									</Button>
								{/if}
								{#if onDelete}
									<Button
										size="sm"
										variant="destructive-outline"
										pending={busy.has(`delete:${alert.id}`)}
										onclick={() => void run(`delete:${alert.id}`, () => onDelete(alert.id))}
									>
										{labels.deleteAlert}
									</Button>
								{/if}
							</div>
						{/if}
					</li>
				{/if}
			{/each}
		</ul>
	{:else if editing !== "new"}
		<p class="senly-customer-portal__empty">{labels.noAlerts}</p>
	{/if}

	{#if editing === "new" && onAdd}
		<div class="senly-customer-portal__card senly-customer-portal__form-card">
			{@render alertForm("new", limited, false)}
		</div>
	{/if}
</section>
