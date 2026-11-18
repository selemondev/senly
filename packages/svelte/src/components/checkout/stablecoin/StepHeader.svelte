<script lang="ts">
	type Props = {
		title: string;
		onBack?: () => void;
		backLabel: string;
		heading?: HTMLHeadingElement;
	};

	let { title, onBack, backLabel, heading = $bindable() }: Props = $props();
</script>

<div class="senly-checkout__stablecoin-head"
	>{#if onBack}<button
			type="button"
			class="senly-checkout__stablecoin-back"
			aria-label={backLabel}
			onclick={onBack}
			><svg
				viewBox="0 0 16 16"
				width="16"
				height="16"
				fill="none"
				stroke="currentColor"
				stroke-width="1.5"
				stroke-linecap="round"
				stroke-linejoin="round"
				aria-hidden="true"
				focusable="false"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg
			></button
		>{/if}<h3 bind:this={heading} class="senly-checkout__stablecoin-title" tabindex="-1"
		>{title}</h3
	></div
>
