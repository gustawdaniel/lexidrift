<script lang="ts">
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { api, errorMessage } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';

	let busy = $state(false);
	let error = $state('');
	let standalone = $state(false);
	const request = $derived(page.url.searchParams.get('request'));
	onMount(() => { standalone = window.self === window.top; });

	async function decide(allow: boolean) {
		if (!standalone || busy || !session.me) return;
		busy = true;
		try {
			const result = await api<{redirect: string}>('/v2/oauth/consent', {method: 'POST', body: {request, allow}});
			window.location.replace(result.redirect);
		} catch (e) {
			error = errorMessage(e);
			busy = false;
		}
	}
</script>

<svelte:head>
	<title>Connect ChatGPT · LexiDrift</title>
	<meta name="referrer" content="no-referrer" />
</svelte:head>
<section class="card mx-auto max-w-lg space-y-4 p-6">
	<h1 class="text-xl font-semibold">Connect ChatGPT to LexiDrift?</h1>
	{#if !request || !/^[A-Za-z0-9_-]{43}$/.test(request)}
		<p>Start the connection from ChatGPT.</p>
	{:else if session.me && standalone}
		<p>ChatGPT will be able to use your LexiDrift account <strong>{session.me.email}</strong> to</p>
		<ul class="list-disc space-y-2 pl-5">
			<li>Read your learning history, mistakes, vocabulary, queue and song information.</li>
			<li>Add words to your queue.</li>
			<li>Record practice answers that can change your review schedule.</li>
		</ul>
		<p class="text-sm text-muted">Only allow this if you started the connection in ChatGPT. Revoke access at any time in Settings → AI.</p>
		{#if error}<p class="notice-bad">{error}</p>{/if}
		<div class="flex gap-3">
			<button class="btn" disabled={busy} onclick={() => decide(false)}>Cancel</button>
			<button class="btn-primary" disabled={busy} onclick={() => decide(true)}>Allow ChatGPT</button>
		</div>
	{:else}
		<p>Open this page in a separate window and sign in to continue.</p>
	{/if}
</section>
