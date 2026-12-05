<script lang="ts">
	import { imagine } from '../media';

	let { prompt }: { prompt: string | undefined } = $props();
	let src = $state<string | null>(null);
	let error = $state<string | null>(null);

	$effect(() => {
		const p = prompt;
		src = null;
		error = null;
		if (!p) return;
		let alive = true;
		imagine(p)
			.then((url) => alive && (src = url))
			.catch((e) => alive && (error = e instanceof Error ? e.message : String(e)));
		return () => (alive = false);
	});
</script>

<div class="aspect-[4/3] w-full overflow-hidden rounded-md border border-line-soft bg-sunken">
	{#if src}
		<img {src} alt="" class="h-full w-full object-cover" />
	{:else if error}
		<div class="flex h-full items-center justify-center p-4 text-center text-xs text-faint" title={error}>no image · {error.slice(0, 90)}</div>
	{:else if prompt}
		<div class="h-full w-full animate-pulse"></div>
	{/if}
</div>
