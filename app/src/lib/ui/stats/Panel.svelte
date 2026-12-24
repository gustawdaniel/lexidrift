<script lang="ts" module>
	export interface PanelGuide {
		why: string;
		read: string;
		action: string;
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	let {
		title,
		hint,
		guide,
		children
	}: { title: string; hint?: string; guide?: PanelGuide; children: Snippet } = $props();

	let open = $state(false);
</script>

<section class="min-w-0 rounded-2xl border border-line bg-panel p-4 sm:p-5">
	<div class="mb-1 flex items-start justify-between gap-2">
		<h2 class="pt-0.5 text-[15px] font-semibold">{title}</h2>
		{#if guide}
			<button
				type="button"
				class="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border font-mono text-[11px] transition-colors {open
					? 'border-accent bg-accent-soft text-accent-ink'
					: 'border-line bg-sunken text-faint hover:border-accent/60 hover:text-ink'}"
				aria-expanded={open}
				aria-label="How to read {title}"
				title="Why this chart exists & how to interpret it"
				onclick={() => (open = !open)}
			>
				?
			</button>
		{/if}
	</div>
	{#if hint}<p class="mb-3 text-xs leading-relaxed text-faint">{hint}</p>{/if}
	{#if guide && open}
		<div class="mb-3 space-y-1.5 rounded-lg border border-accent-line/60 bg-accent-soft/45 px-3 py-2.5 text-xs leading-relaxed text-ink">
			<p><span class="font-mono text-[10px] font-semibold tracking-wider text-accent-ink uppercase">Why · </span>{guide.why}</p>
			<p><span class="font-mono text-[10px] font-semibold tracking-wider text-accent-ink uppercase">How to read · </span>{guide.read}</p>
			<p><span class="font-mono text-[10px] font-semibold tracking-wider text-accent-ink uppercase">Action · </span>{guide.action}</p>
		</div>
	{/if}
	{@render children()}
</section>
