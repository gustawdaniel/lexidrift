<script lang="ts">
	import { page } from '$app/state';
	const focused = $derived(page.url.searchParams.get('topic') === 'su-sus');
	const possessives = [
		['Her books', 'María lee ___ libros.', 'sus', 'su', 'Libros is plural. One owner can have several books.'],
		['Their house', 'Ana y Luis venden ___ casa.', 'su', 'sus', 'Casa is singular even though two people own it.'],
		['Your keys (formal)', 'Señora, aquí están ___ llaves.', 'sus', 'su', 'Llaves is plural. The same form works for his, her, their and formal your.'],
		['His sister', 'Pedro llama a ___ hermana.', 'su', 'sus', 'Hermana is singular. Gender does not change su.']
	];
	const headings = ['Subject · kto?', 'Direct · kogo? co?', 'Indirect · komu?', 'With · z kim?', 'Possessive', 'Reflexive'];
	const tables = {
		English: [
			'I|me|me|with me|my|myself', 'you|you|you|with you|your|yourself', 'he|him|him|with him|his|himself',
			'she|her|her|with her|her|herself', 'it|it|it|with it|its|itself', 'we|us|us|with us|our|ourselves',
			'you|you|you|with you|your|yourselves', 'they|them|them|with them|their|themselves'
		],
		Spanish: [
			'yo|me|me|conmigo|mi/mis|me', 'tú|te|te|contigo|tu/tus|te', 'él|lo|le|con él|su/sus|se', 'ella|la|le|con ella|su/sus|se',
			'usted|lo/la|le|con usted|su/sus|se', 'nosotros/as|nos|nos|con nosotros/as|nuestro/a/os/as|nos',
			'vosotros/as|os|os|con vosotros/as|vuestro/a/os/as|os', 'ellos/as|los/las|les|con ellos/as|su/sus|se', 'ustedes|los/las|les|con ustedes|su/sus|se'
		],
		German: [
			'ich|mich|mir|mit mir|mein|mich', 'du|dich|dir|mit dir|dein|dich', 'er|ihn|ihm|mit ihm|sein|sich',
			'sie|sie|ihr|mit ihr|ihr|sich', 'es|es|ihm|mit ihm|sein|sich', 'wir|uns|uns|mit uns|unser|uns',
			'ihr|euch|euch|mit euch|euer|euch', 'sie|sie|ihnen|mit ihnen|ihr|sich', 'Sie|Sie|Ihnen|mit Ihnen|Ihr|sich'
		],
		Polish: [
			'ja|mnie|mi/mnie|ze mną|mój|się', 'ty|cię/ciebie|ci/tobie|z tobą|twój|się', 'on|go/jego|mu/jemu|z nim|jego|się',
			'ona|ją|jej|z nią|jej|się', 'ono|je|mu/jemu|z nim|jego|się', 'my|nas|nam|z nami|nasz|się',
			'wy|was|wam|z wami|wasz|się', 'oni/one|ich/je|im|z nimi|ich|się'
		],
		Russian: [
			'я|меня|мне|со мной|мой|себя', 'ты|тебя|тебе|с тобой|твой|себя', 'он|его|ему|с ним|его|себя',
			'она|её|ей|с ней|её|себя', 'оно|его|ему|с ним|его|себя', 'мы|нас|нам|с нами|наш|себя',
			'вы|вас|вам|с вами|ваш|себя', 'они|их|им|с ними|их|себя'
		]
	};
	const verbs = [
		['anrufen', 'Ich rufe dich an.', 'Ruf mich an!', 'call'],
		['anfangen', 'Ich fange an.', 'Fang an!', 'start'],
		['ankommen', 'Ich komme an.', 'Komm gut an!', 'arrive'],
		['anmachen', 'Ich mache das Licht an.', 'Mach das Licht an!', 'switch on']
	];
	const general = [
		['I see my brother', 'Ich sehe ___ Bruder.', 'meinen', 'meinem', 'Sehen takes an accusative object. Bruder is masculine, so mein takes -en.'],
		['With my brother', 'Mit ___ Bruder.', 'meinem', 'meinen', 'Mit takes dative. Masculine and neuter use -em.'],
		['With my sister', 'Mit ___ Schwester.', 'meiner', 'meine', 'Schwester is feminine. Mit takes dative, so use meiner.'],
		['Ask her', 'Pregúntale a ___.', 'ella', 'su', 'le marks the recipient. The stressed form after a is ella. Su needs a noun, as in su madre.'],
		['I see her', '___ veo.', 'La', 'Le', 'La is the direct object. Compare Le doy agua (I give her water) and Se lava (she washes herself).'],
		['Look at this', 'Mira ___.', 'esto', 'aquello', 'Esto is near me, eso further away, aquello over there. They can point to an idea. Spanish nouns have masculine or feminine gender.'],
		['I feel cold', '___ ist kalt.', 'Mir', 'Es', 'Mir is dative and names the person feeling cold. Es ist kalt describes the temperature.'],
		['It doesn’t matter anyway', 'Ist ___ egal.', 'sowieso', 'mir', 'Mir makes it personal (I don’t care). Sowieso adds “anyway”. Doch would need more context.'],
		['Soften a request casually', 'Ruf mich ___ an.', 'mal', 'zweimal', 'Ruf mich an is a direct request. Mal softens it. Bitte also fits and explicitly says please. Zweimal asks for two calls.'],
		['Encourage someone who hesitates', 'Komm ___ mit!', 'doch', 'nie', 'Komm mit is a direct invitation. Doch adds encouragement.'],
		['Remind someone of shared knowledge', 'Das weißt du ___ schon.', 'ja', 'morgen', 'Ja appeals to what you both know. Here schon means already.'],
		['Show interest in a question', 'Was machst du ___?', 'denn', 'nie', 'Denn can make a question sound curious. Tone can also make it impatient.'],
		['Accept an unavoidable fact', 'Das ist ___ so.', 'eben', 'sehr', 'Eben presents it as a fact to accept. Halt often works here too.'],
		['Resign yourself to a change', 'Dann gehe ich ___ allein.', 'halt', 'sehr', 'Halt suggests you are settling for going alone.'],
		['Reassure a friend', 'Das wird ___ klappen.', 'schon', 'nie', 'Schon conveys confidence here. Without it, you simply predict success.'],
		['Complete anrufen (to call)', 'Ich rufe dich ___.', 'an', 'mit', 'Rufe and an belong together. Mich or dich is the accusative object. Compare an der Tür, where an is a preposition.']
	];
	const questions = $derived(focused ? possessives : general);
	let index = $state(0);
	let answer = $state('');
	$effect(() => {
		void focused;
		index = 0;
		answer = '';
	});
	const q = $derived(questions[index % questions.length]);
	const options = $derived([q[2],q[3]].sort());
</script>

<svelte:head><title>Grammar practice · LexiDrift</title></svelte:head>
<main class="mx-auto max-w-3xl space-y-5 px-4 py-6">
	<a href="/words" class="text-sm text-accent-ink">← Words</a>
	<h1 class="text-2xl font-semibold">{focused ? 'Spanish · su or sus?' : 'Grammar in context'}</h1>
	{#if focused}
		<p>Choose by the number of the noun that follows. The number of owners and the gender of the noun do not change the form.</p>
		<div class="grid gap-3 sm:grid-cols-2">
			<div class="card p-4"><strong>su · one</strong><p>su libro · su casa</p></div>
			<div class="card p-4"><strong>sus · more than one</strong><p>sus libros · sus casas</p></div>
		</div>
		<p>Both can mean his, her, its, their or your (usted / ustedes). For example, <b>sus libros</b> can mean her books or their books. Use <b>los libros de ella</b> to make the owner explicit.</p>
	{:else}
		<a class="text-accent-ink" href="/grammar?topic=su-sus">Spanish possessives · Practice su vs. sus →</a>
	{/if}
	<section class="space-y-4 rounded-2xl border border-line bg-panel p-5">
		<p class="text-sm text-muted">{index + 1} / {questions.length} · {q[0]}</p>
		<p class="text-xl font-semibold">{q[1]}</p>
		<div class="flex gap-2">
			{#each options as option}
				<button class="btn" aria-pressed={option === answer} onclick={() => answer = option}>{option}</button>
			{/each}
		</div>
		{#if answer}
			<p role="status"><strong>{answer === q[2] ? 'Correct' : 'Best fit · ' + q[2]}</strong> · {q[4]}</p>
			<button class="btn-primary" onclick={() => { index = (index + 1) % questions.length; answer = ''; }}>{index === questions.length - 1 ? 'Start again' : 'Next'}</button>
		{/if}
	</section>
	{#if focused}
		<a class="text-accent-ink" href="/grammar">All grammar topics →</a>
	{:else}
	<h2 class="text-xl font-semibold">Pronouns by role</h2>
	<p>Personal, possessive and reflexive describe types of words. Case describes their form in a sentence. Compare German <b>mit mir</b> (dative) and Polish <b>ze mną</b> (instrumental). The questions below are cues. Each language chooses its own case.</p>
	<p class="text-sm text-muted">Possessives show a base form before a noun. Endings can change with the noun. Reflexives show the direct object form, as in ich wasche mich. Compare ich wasche mir die Hände.</p>
	{#each Object.entries(tables) as [name, rows]}
		<details open class="rounded-xl border border-line bg-panel p-3">
			<summary class="cursor-pointer font-semibold">{name}</summary>
			<div class="overflow-x-auto">
				<table class="data-table">
					<thead><tr>{#each headings as h}<th>{h}</th>{/each}</tr></thead>
					<tbody>{#each rows as row}<tr>{#each row.split('|') as value}<td>{value}</td>{/each}</tr>{/each}</tbody>
				</table>
			</div>
		</details>
	{/each}
	<h2 class="text-xl font-semibold">German possessives in context</h2>
	<p>Choose the owner first (mein, dein, sein, ihr). The noun after it determines gender and number. The sentence determines case.</p>
	<div class="overflow-x-auto">
		<table class="data-table">
			<thead><tr><th>Case</th><th>Masculine</th><th>Feminine</th><th>Neuter</th><th>Plural</th></tr></thead>
			<tbody>
				<tr><td>Nominative · subject</td><td>mein Bruder</td><td>meine Schwester</td><td>mein Kind</td><td>meine Kinder</td></tr>
				<tr><td>Accusative · ich sehe …</td><td>mein<b>en</b> Bruder</td><td>meine Schwester</td><td>mein Kind</td><td>meine Kinder</td></tr>
				<tr><td>Dative · mit …</td><td>mein<b>em</b> Bruder</td><td>mein<b>er</b> Schwester</td><td>mein<b>em</b> Kind</td><td>mein<b>en</b> Kindern</td></tr>
				<tr><td>Genitive · das Foto …</td><td>meines Bruders</td><td>meiner Schwester</td><td>meines Kindes</td><td>meiner Kinder</td></tr>
			</tbody>
		</table>
	</div>
	<h2 class="text-xl font-semibold">German particles and split verbs</h2>
	<p>Komm her! → Komm mal her! The second sounds more casual. Try the same with Warte mal and Schau mal. Compare einmal (once), zweimal (twice), noch mal (again) and zwei mal drei (two times three).</p>
	{#each verbs as [verb, statement, command, meaning]}
		<div class="rounded-xl bg-sunken p-3"><strong>{verb}</strong> · {meaning}<p>{statement} → {command}</p></div>
	{/each}
	{/if}
</main>
