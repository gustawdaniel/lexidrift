<script lang="ts">
	import { untrack } from 'svelte';
	import { api, errorMessage, type AnswerPayload, type WordMistakes } from '../state/api';
	import { learn, type Entry } from '../state/learn.svelte';
	import WordMemory from './WordMemory.svelte';
	import RelatedWords from './RelatedWords.svelte';
	import WordProgress from './WordProgress.svelte';

	// Notatka i wcześniejsze pomyłki pod kartą, tylko po odpowiedzi. Po błędzie pomyłki ładują się same, inaczej na życzenie.
	// answer = odpowiedź z ekranu, jeszcze niezapisana: wykres pokazuje, co zmieni
	let { entry, wrong = false, answer }: { entry: Entry; wrong?: boolean; answer?: () => AnswerPayload } = $props();
	// Niezapisany szkic zapisuje się przy zamykaniu karty, a wtedy `entry` ze strony wskazuje już następne słowo
	const own = untrack(() => entry);
	const id = own.item.definition.id;

	let history = $state<WordMistakes | null>(null);
	let loading = $state(false);
	let error = $state<string | null>(null);

	async function loadMistakes() {
		if (loading) return;
		loading = true;
		error = null;
		try {
			history = await api<WordMistakes>(`/v2/words/${id}/mistakes`, { timeoutMs: 15_000 });
		} catch (e) {
			error = errorMessage(e);
		} finally {
			loading = false;
		}
	}
	$effect(() => {
		if (untrack(() => wrong)) untrack(() => void loadMistakes());
	});
</script>

<WordMemory
	note={learn.noteOf(own)}
	mistakes={history?.mistakes ?? null}
	mistakesTotal={history?.total}
	mistakesLoading={loading}
	mistakesError={error}
	lang={own.item.lang}
	onsave={(text) => learn.saveNote(own, text)}
	onresolve={(keep) => learn.resolveNote(own, keep)}
	onshowmistakes={() => void loadMistakes()}
/>
<RelatedWords {id} lang={own.item.lang} />
<WordProgress {id} lang={own.item.lang} rank={own.item.definition.rank} learning={own.isNew} preview={answer && (() => learn.preview(own, answer()))} />
