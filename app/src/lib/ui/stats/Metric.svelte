<script lang="ts">
	// Jedna liczba z opisem; `help` = dokładna definicja, `tone` tylko gdy liczba wymaga uwagi
	let { label, value, sub, help, href, tone }: { label: string; value: string; sub?: string; help?: string; href?: string; tone?: 'ok' | 'warn' | 'bad' } = $props();
	const color = $derived(tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : tone === 'bad' ? 'text-bad' : 'text-ink');
</script>

<svelte:element this={href ? 'a' : 'div'} {href} title={help} class="block min-w-0 bg-panel p-4 {href ? 'transition-colors hover:bg-sunken' : ''}">
	<span class="block text-[13px] text-muted">{label}</span>
	<span class="mt-1 block text-2xl font-semibold tracking-tight tabular-nums {color}">{value}</span>
	{#if sub}<span class="mt-0.5 block text-xs text-faint tabular-nums">{sub}</span>{/if}
</svelte:element>
