<script lang="ts">
	import { listen, speechSupported, type Listening } from '../speech';
	import type { Lang } from '../langs';

	// Przycisk mikrofonu: mówisz odpowiedź zamiast pisać. Skrót: Alt+M.
	let {
		lang,
		onresult,
		onlistening,
		disabled = false
	}: { lang: Lang; onresult: (text: string) => void; onlistening?: (active: boolean) => void; disabled?: boolean } = $props();
	let active = $state<Listening | null>(null);
	let busy = $state(false);
	let error = $state<string | null>(null);
	const supported = speechSupported();

	async function toggle() {
		if (disabled) return;
		if (active) {
			active.stop();
			return;
		}
		error = null;
		try {
			const session = listen(lang);
			active = session;
			busy = true;
			onlistening?.(true);
			const text = await session.result;
			if (text) onresult(text);
			else error = 'Nothing heard — try again';
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			active = null;
			busy = false;
			onlistening?.(false);
		}
	}

	function onkey(e: KeyboardEvent) {
		if (e.altKey && e.code === 'KeyM') {
			e.preventDefault();
			void toggle();
		}
	}
</script>

<svelte:window onkeydown={onkey} />

{#if supported}
	<button
		type="button"
		class="btn h-11 w-11 shrink-0 px-0 sm:h-10 sm:w-10 {active ? 'border-bad text-bad' : ''}"
		onclick={toggle}
		{disabled}
		aria-label={active ? 'Stop listening' : `Say it (${lang.toUpperCase()})`}
		title={error ?? (active ? 'Listening… click to stop' : `Say it in ${lang.toUpperCase()} (Alt+M)`)}
	>
		{#if active}
			<span class="h-3 w-3 animate-pulse rounded-full bg-bad"></span>
		{:else}
			<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class={error ? 'text-bad' : ''}>
				<rect x="9" y="2" width="6" height="12" rx="3"></rect><path d="M5 10a7 7 0 0 0 14 0"></path><path d="M12 17v5"></path>
			</svg>
		{/if}
	</button>
{/if}
{#if error && !busy}<span class="sr-only" role="status">{error}</span>{/if}
