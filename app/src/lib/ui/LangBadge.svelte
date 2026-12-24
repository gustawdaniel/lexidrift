<script lang="ts">
	import { LANG_FLAG, LANG_NAME, type Lang } from '../langs';
	// sama flaga; nazwa języka zostaje w tooltipie i dla czytników ekranu
	let { lang, big = false }: { lang: Lang; big?: boolean } = $props();
</script>

<span class="inline-block shrink-0 align-middle leading-none {big ? 'text-2xl' : 'text-base'}" role="img" aria-label={LANG_NAME[lang]} title={LANG_NAME[lang]}>{LANG_FLAG[lang]}</span>
