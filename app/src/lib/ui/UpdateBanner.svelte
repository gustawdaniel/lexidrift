<script lang="ts">
	import { updated } from '$app/state';

	// SvelteKit sam sprawdza wersję co godzinę; po powrocie do aplikacji sprawdzamy od razu (PWA potrafi wisieć otwarta całymi dniami)
	const onvisibilitychange = () => {
		if (document.visibilityState === 'visible') void updated.check().catch(() => undefined);
	};
</script>

<svelte:document {onvisibilitychange} />

{#if updated.current}
	<div role="status" class="flex items-center justify-center gap-3 border-b border-accent-line bg-accent-soft px-3 py-1.5 text-xs text-accent-ink">
		<span>New version available</span>
		<button type="button" class="btn h-7 px-2.5 text-xs" onclick={() => location.reload()}>Reload</button>
	</div>
{/if}
