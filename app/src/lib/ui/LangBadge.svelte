<script lang="ts">
	import { LANG_FLAG, LANG_TEXT, type Lang } from '../langs';
	let { lang, label = true }: { lang: Lang; label?: boolean } = $props();
</script>

<span class="inline-flex items-center gap-1 font-mono text-[12px] font-medium uppercase {LANG_TEXT[lang]}">
	<span aria-hidden="true">{LANG_FLAG[lang]}</span>{#if label}{lang}{/if}
</span>
