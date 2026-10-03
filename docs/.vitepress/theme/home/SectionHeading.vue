<script setup lang="ts">
const props = withDefaults(
	defineProps<{
		eyebrow?: string;
		title: string;
		continuation?: string;
		lede?: string;
		level?: 1 | 2 | 3;
	}>(),
	{ level: 2 },
);
</script>

<template>
	<div class="flex flex-col items-start gap-4 text-left">
		<p
			v-if="props.eyebrow"
			class="font-mono text-xs uppercase tracking-wide text-white/70"
		>
			{{ props.eyebrow }}
		</p>
		<component :is="`h${props.level}`" class="text-balance">
			<span class="text-white">{{ props.title }}</span>
			<span v-if="props.continuation" class="block text-grey">{{
				props.continuation
			}}</span>
		</component>
		<p v-if="props.lede" class="max-w-xl text-pretty text-white/70">
			{{ props.lede }}
		</p>
	</div>
</template>
