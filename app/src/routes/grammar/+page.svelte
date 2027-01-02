<script lang="ts">
	import { page } from '$app/state';
	const topic = $derived(page.url.searchParams.get('topic') ?? '');
	const subjects = [
		['Sus amigos son muy amables.', '___ friends are very kind.', 'Their', 'They', 'Friends is the subject noun. Their tells us whose friends. The Spanish sentence alone does not identify the owner.'],
		['Ellos son muy amables.', '___ are very kind.', 'They', 'Their', 'Ellos is the subject. They can stand on its own before are.'],
		['Ellas visitan a sus amigos.', 'They visit ___ friends.', 'their', 'they', 'Ellas tells us who visits. Sus tells us whose friends.'],
		['They read their books.', '___ leen sus libros.', 'Ellos', 'Sus', 'Ellos is the subject. Ellas also works for an all-female group. Spanish often leaves the subject out.'],
		['They read their book.', 'Ellas leen ___ libro.', 'su', 'ellas', 'Ellas means they. Their goes with libro. One book takes su, even with multiple owners.']
	];
	const roles = [
		['Ana and Luis are looking for their books.', 'Ana y Luis buscan ___ libros.', 'sus', 'nos', 'Whose books? Their books. Sus belongs with the plural noun libros.'],
		['Ana and Luis see us.', 'Ana y Luis ___ ven.', 'nos', 'sus', 'Who do they see? Us. Nos is the direct object of ven.'],
		['They give us a book.', 'Ellos ___ dan un libro.', 'nos', 'sus', 'Who receives the book? We do. Nos is the indirect object of dan.'],
		['They show us their photos.', 'Nos enseñan ___ fotos.', 'sus', 'nos', 'Nos means us, the people seeing the photos. Sus tells us whose photos they are.'],
		['They show us our photos.', 'Nos enseñan ___ fotos.', 'nuestras', 'sus', 'Our photos belong to us. Nuestras agrees with fotos, a feminine plural noun.']
	];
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
	const cases = [
		['I see my brother', 'Ich sehe ___ Bruder.', 'meinen', 'meinem', 'Sehen takes an accusative object. Bruder is masculine, so mein takes -en.'],
		['With my brother', 'Mit ___ Bruder.', 'meinem', 'meinen', 'Mit takes dative. Masculine and neuter use -em.'],
		['With my sister', 'Mit ___ Schwester.', 'meiner', 'meine', 'Schwester is feminine. Mit takes dative, so use meiner.'],
	];
	const spanish = [
		['Ask her', 'Pregúntale a ___.', 'ella', 'su', 'le marks the recipient. The stressed form after a is ella. Su needs a noun, as in su madre.'],
		['I see her', '___ veo.', 'La', 'Le', 'La is the direct object. Compare Le doy agua (I give her water) and Se lava (she washes herself).'],
		['Look at this', 'Mira ___.', 'esto', 'aquello', 'Esto is near me, eso further away, aquello over there. They can point to an idea. Spanish nouns have masculine or feminine gender.'],
	];
	const dative = [
		['I feel cold', '___ ist kalt.', 'Mir', 'Es', 'Mir is dative and names the person feeling cold. Es ist kalt describes the temperature.'],
	];
	const particles = [
		['It doesn’t matter anyway', 'Ist ___ egal.', 'sowieso', 'mir', 'Mir makes it personal (I don’t care). Sowieso adds “anyway”. Doch would need more context.'],
		['Soften a request casually', 'Ruf mich ___ an.', 'mal', 'zweimal', 'Ruf mich an is a direct request. Mal softens it. Bitte also fits and explicitly says please. Zweimal asks for two calls.'],
		['Encourage someone who hesitates', 'Komm ___ mit!', 'doch', 'nie', 'Komm mit is a direct invitation. Doch adds encouragement.'],
		['Remind someone of shared knowledge', 'Das weißt du ___ schon.', 'ja', 'morgen', 'Ja appeals to what you both know. Here schon means already.'],
		['Show interest in a question', 'Was machst du ___?', 'denn', 'nie', 'Denn can make a question sound curious. Tone can also make it impatient.'],
		['Accept an unavoidable fact', 'Das ist ___ so.', 'eben', 'sehr', 'Eben presents it as a fact to accept. Halt often works here too.'],
		['Resign yourself to a change', 'Dann gehe ich ___ allein.', 'halt', 'sehr', 'Halt suggests you are settling for going alone.'],
		['Reassure a friend', 'Das wird ___ klappen.', 'schon', 'nie', 'Schon conveys confidence here. Without it, you simply predict success.'],
	];
	const split = [
		['Complete anrufen (to call)', 'Ich rufe dich ___.', 'an', 'mit', 'Rufe and an belong together. Mich or dich is the accusative object. Compare an der Tür, where an is a preposition.']
	];
	const topics = [
		{ id: 'subject-owner', title: 'Spanish · they or their?', hint: 'Who? Whose? · ellos, ellas, su, sus', questions: subjects },
		{ id: 'sus-nos', title: 'Spanish · sus vs. nos', hint: 'Their, us or our? · sus, nos, nuestros, nuestras', questions: roles },
		{ id: 'su-sus', title: 'Spanish · su or sus?', hint: 'One book or several? · su libro, sus libros', questions: possessives },
		{ id: 'spanish', title: 'Spanish · pronouns in context', hint: 'ella, la, le, esto, aquello', questions: spanish },
		{ id: 'cases', title: 'German · possessives and cases', hint: 'mein, meinen, meinem, meiner', questions: cases },
		{ id: 'dative', title: 'German · feelings in the dative', hint: 'Mir ist kalt, es ist kalt', questions: dative },
		{ id: 'particles', title: 'German · particles', hint: 'mal, doch, ja, denn, eben, halt, schon, sowieso', questions: particles },
		{ id: 'split', title: 'German · separable verbs', hint: 'anrufen, anfangen, ankommen, anmachen', questions: split },
		...Object.entries(tables).map(([name, rows]) => ({
			id: name, title: name + ' · pronouns by role', hint: rows.map(row => row.split('|')[0]).join(', '), questions: [] as string[][]
		}))
	];
	const current = $derived(topics.find(t => t.id === topic));
	const questions = $derived(current?.questions ?? []);
	let index = $state(0);
	let answer = $state('');
	$effect(() => {
		void topic;
		index = 0;
		answer = '';
	});
</script>

<svelte:head><title>Grammar practice · LexiDrift</title></svelte:head>
<main class="mx-auto max-w-3xl space-y-5 px-4 py-6">
	<a href="/words" class="text-sm text-accent-ink">← Words</a>
	{#if !current}
		<h1 class="text-2xl font-semibold">Grammar in context</h1>
		<div class="grid gap-3 sm:grid-cols-2">
			{#each topics as t}
				<a class="card space-y-1 p-4 hover:border-accent" href={'/grammar?topic=' + t.id}>
					<h2 class="font-semibold text-accent-ink">{t.title}</h2>
					<p class="text-sm text-muted">{t.hint}</p>
				</a>
			{/each}
		</div>
	{:else}
	<a class="ml-4 text-sm text-accent-ink" href="/grammar">All grammar topics</a>
	<h1 class="text-2xl font-semibold">{current.title}</h1>
	{#if topic === 'subject-owner'}
		<p>Ask two questions. <b>Who?</b> They · ellos or ellas. <b>Whose?</b> Their · su or sus.</p>
		<div class="card space-y-3 p-4">
			<p><b>Ellos</b> son muy amables. → <b>They</b> are very kind.</p>
			<p><b>Sus</b> amigos son muy amables. → <b>Their</b> friends are very kind.</p>
			<p><b>Ellas</b> leen <b>sus</b> libros. → <b>They</b> read <b>their</b> books.</p>
		</div>
		<p>In <b>sus amigos</b>, the friends are plural. The owner could be one person or several. Depending on context, <b>sus</b> can mean his, her, its, your or their.</p>
		<a class="text-sm text-accent-ink" href="/grammar?topic=su-sus">Practice singular and plural · su vs. sus →</a>
	{:else if topic === 'sus-nos'}
		<p><b>Sus</b> tells you whose things they are. <b>Nos</b> can mean “us” when we are the people someone sees or gives something to.</p>
		<div class="card space-y-2 p-4">
			<p lang="es">Ana y Luis <b class="text-accent-ink">nos</b> enseñan <b class="text-accent-ink">sus</b> fotos.</p>
			<p>Ana and Luis show <b>us</b> <b>their</b> photos.</p>
		</div>
		<div class="overflow-x-auto">
			<table class="data-table">
				<thead><tr><th>Who?</th><th>They see…</th><th>They give a book to…</th><th>Whose books?</th></tr></thead>
				<tbody>
					<tr><td>we · nosotros/as</td><td>us · nos ven</td><td>us · nos dan un libro</td><td>our · nuestros libros</td></tr>
					<tr><td>they · ellos/as</td><td>them · los/las ven</td><td>them · les dan un libro</td><td>their · sus libros</td></tr>
				</tbody>
			</table>
		</div>
		<p class="text-sm text-muted">On its own, sus does not identify the owner. It can also mean his, her, its or your (usted or ustedes). The ending -s refers to the things owned.</p>
		<a class="text-sm text-accent-ink" href="/grammar?topic=su-sus">Practice singular and plural · su vs. sus →</a>
	{:else if topic === 'su-sus'}
		<p>Choose by the number of the noun that follows. The number of owners and the gender of the noun do not change the form.</p>
		<div class="grid gap-3 sm:grid-cols-2">
			<div class="card p-4"><strong>su · one</strong><p>su libro · su casa</p></div>
			<div class="card p-4"><strong>sus · more than one</strong><p>sus libros · sus casas</p></div>
		</div>
		<p>Both can mean his, her, its, their or your (usted / ustedes). For example, <b>sus libros</b> can mean her books or their books. Use <b>los libros de ella</b> to make the owner explicit.</p>
		<a class="text-sm text-accent-ink" href="/grammar?topic=sus-nos">Practice their vs. us · sus vs. nos →</a>
	{/if}
	{#if questions.length}
	{@const q = questions[index % questions.length]}
	{@const options = [q[2], q[3]].sort()}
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
	{/if}
	{#if Object.hasOwn(tables, topic)}
	<p>Personal, possessive and reflexive describe types of words. Case describes their form in a sentence. Compare German <b>mit mir</b> (dative) and Polish <b>ze mną</b> (instrumental). The questions below are cues. Each language chooses its own case.</p>
	<p class="text-sm text-muted">Possessives show a base form before a noun. Endings can change with the noun. Reflexives show the direct object form, as in ich wasche mich. Compare ich wasche mir die Hände.</p>
	{#each Object.entries(tables).filter(([name]) => name === topic) as [name, rows]}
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
	{:else if topic === 'cases'}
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
	{:else if topic === 'particles'}
	<p>Komm her! → Komm mal her! The second sounds more casual. Try the same with Warte mal and Schau mal. Compare einmal (once), zweimal (twice), noch mal (again) and zwei mal drei (two times three).</p>
	{:else if topic === 'split'}
	<p>The prefix moves to the end of a main clause. Compare <b>anrufen</b> with <b>Ich rufe dich an.</b></p>
	{#each verbs as [verb, statement, command, meaning]}
		<div class="rounded-xl bg-sunken p-3"><strong>{verb}</strong> · {meaning}<p>{statement} → {command}</p></div>
	{/each}
	{/if}
	{/if}
</main>
