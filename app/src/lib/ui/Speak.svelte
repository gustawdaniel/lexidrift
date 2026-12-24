<script lang="ts">
	import { speak } from '../media';
	import type { Lang } from '../langs';

	let { lang, text, label = 'Play pronunciation' }: { lang: Lang; text: string; label?: string } = $props();
	let error = $state<string | null>(null);
	let busy = $state(false);

	async function play() {
		busy = true;
		error = null;
		try {
			await speak(lang, text);
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		} finally {
			busy = false;
		}
	}
</script>

<button type="button" class="btn-quiet h-8 w-8 shrink-0 rounded-full px-0" onclick={play} aria-label={label} title={error ?? label} disabled={busy}>
	<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class={error ? 'text-bad' : ''}>
		<path d="M11 5 6 9H2v6h4l5 4V5z"></path><path d="M15.5 8.5a5 5 0 0 1 0 7"></path>{#if !error}<path d="M19 5a9 9 0 0 1 0 14"></path>{/if}
	</svg>
</button>
