<script lang="ts">
	import { LANG_NAME, LANG_PILL, type Lang } from '../langs';
	// label = pełna nazwa języka; bez niej sam kod (listy, tabele)
	let { lang, label = true }: { lang: Lang; label?: boolean } = $props();
</script>

<span class="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] leading-4 font-semibold {LANG_PILL[lang]}" title={LANG_NAME[lang]}>
	{label ? LANG_NAME[lang] : lang.toUpperCase()}
</span>
