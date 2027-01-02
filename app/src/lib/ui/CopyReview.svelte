<script lang="ts">
	let { label, review }: { label: string; review: () => string } = $props();
	let copied = $state(false);
	let manualCopy = $state('');
	async function copyCard() {
		const text = review();
		try {
			await navigator.clipboard.writeText(text);
			manualCopy = '';
			copied = true;
			setTimeout(() => copied = false, 2000);
		} catch {
			copied = false;
			manualCopy = text;
		}
	}
</script>

<div class="relative float-right ml-2 -mt-2">
	<span role="status" class="absolute right-0 top-full text-xs text-ok">{copied ? 'Copied' : ''}</span>
	<button type="button" class="btn-quiet h-10 w-10 !p-0" aria-label={label} title={label} onclick={copyCard}>
		<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">
			<rect x="8" y="8" width="13" height="13" rx="2" />
			<path d="M5 16a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2" />
		</svg>
	</button>
</div>
{#if manualCopy}
	<label class="block clear-both text-sm">Clipboard unavailable. Select and copy the text below.
		<textarea class="field w-full" rows="5" readonly value={manualCopy} onfocus={(e) => e.currentTarget.select()}></textarea>
	</label>
{/if}
