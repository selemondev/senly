<script lang="ts">
	type Props = { tone: "error" | "warning" | "info"; text: string };

	let { tone, text }: Props = $props();
</script>

<p
	class="senly-checkout__stablecoin-note"
	data-tone={tone}
	role={tone === "error" ? "alert" : undefined}>{text}</p
>
