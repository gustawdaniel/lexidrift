<script lang="ts" module>
	export interface PanelGuide {
		why: string;
		read: string;
		action: string;
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	// Każdy wykres ma tę samą budowę: pytanie → odpowiedź z danych → wykres → metoda (rozwijana).
	let {
		title,
		sub,
		finding,
		method,
		guide,
		controls,
		children
	}: { title: string; sub?: string; finding?: string | null; method?: string; guide?: PanelGuide; controls?: Snippet; children: Snippet } = $props();
</script>

<section class="flex min-w-0 flex-col rounded-2xl border border-line bg-panel p-4 sm:p-6">
	<div class="mb-4 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
		<div class="min-w-0 flex-1 basis-72">
			<h2 class="text-base font-semibold">{title}</h2>
			{#if finding}<p class="mt-1 max-w-prose text-[15px] leading-relaxed">{finding}</p>{/if}
			{#if sub}<p class="mt-1 max-w-prose text-[13px] leading-relaxed text-muted">{sub}</p>{/if}
		</div>
		{#if controls}{@render controls()}{/if}
	</div>
	{@render children()}
	{#if guide || method}
		<details class="mt-auto pt-4 text-[13px] leading-relaxed">
			<summary class="inline-flex h-8 cursor-pointer items-center rounded-md text-muted hover:text-ink">How to read this</summary>
			<dl class="mt-2 max-w-prose space-y-2 rounded-xl bg-sunken p-4 text-muted">
				{#if guide}
					<div><dt class="font-medium text-ink">Why it matters</dt><dd>{guide.why}</dd></div>
					<div><dt class="font-medium text-ink">Reading the chart</dt><dd>{guide.read}</dd></div>
					<div><dt class="font-medium text-ink">What to do</dt><dd>{guide.action}</dd></div>
				{/if}
				{#if method}<div><dt class="font-medium text-ink">Method</dt><dd>{method}</dd></div>{/if}
			</dl>
		</details>
	{/if}
</section>
