<script lang="ts" module>
	export type ProgressStage = "sent" | "seen" | "final";

	const STAGES: readonly ProgressStage[] = ["sent", "seen", "final"];
</script>

<script lang="ts">
	type Props = {
		stage: ProgressStage | null;
		labels: Record<ProgressStage, string>;
		name?: string;
	};

	let { stage, labels, name }: Props = $props();
	const done = $derived(stage === null ? -1 : STAGES.indexOf(stage));
</script>

<ol class="senly-checkout__progress" aria-label={name}
	>{#each STAGES as stop, index (stop)}{const state = $derived(index <= done ? "done" : index === done + 1 ? "current" : "todo")}<li
			class="senly-checkout__progress-stop"
			data-state={state}
			aria-current={state === "current" ? "step" : undefined}
			><span class="senly-checkout__progress-dot" aria-hidden="true"></span><span
				class="senly-checkout__progress-label">{labels[stop]}</span
			></li
		>{/each}</ol
>
