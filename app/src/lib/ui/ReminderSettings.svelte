<script lang="ts">
	import { api, errorMessage, type Me } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';

	// Wieczorne przypomnienie: powiadomienie push o wybranej godzinie, gdy zostały powtórki na dziś.
	const reminder = $derived(session.me?.reminder);
	let time = $state(session.me?.reminder?.time ?? '21:30');
	let busy = $state(false);
	let note = $state<{ ok: boolean; text: string } | null>(null);

	const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
	const isIos = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent);
	const standalone = typeof window !== 'undefined' && window.matchMedia('(display-mode: standalone)').matches;

	function keyBytes(base64: string): Uint8Array<ArrayBuffer> {
		const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
		const raw = atob(padded);
		const out = new Uint8Array(new ArrayBuffer(raw.length));
		for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
		return out;
	}

	async function run(action: () => Promise<string>) {
		busy = true;
		note = null;
		try {
			note = { ok: true, text: await action() };
		} catch (e) {
			note = { ok: false, text: errorMessage(e) };
		} finally {
			busy = false;
		}
	}

	const enable = () =>
		run(async () => {
			if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for this site — allow them in the browser settings.');
			const reg = await navigator.serviceWorker.ready;
			const { publicKey } = await api<{ publicKey: string | null }>('/v2/push/key');
			if (!publicKey) throw new Error('Reminders are not configured on the server yet.');
			const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
			const json = sub.toJSON();
			session.me = await api<Me>('/v2/push/subscribe', {
				method: 'POST',
				body: { subscription: { endpoint: json.endpoint, keys: json.keys }, time, tz: new Date().getTimezoneOffset() }
			});
			return `On — every evening at ${time} if there are reviews left.`;
		});

	const disable = () =>
		run(async () => {
			const reg = await navigator.serviceWorker.getRegistration();
			const sub = await reg?.pushManager.getSubscription();
			const endpoint = sub?.endpoint;
			await sub?.unsubscribe();
			session.me = await api<Me>('/v2/push/unsubscribe', { method: 'POST', body: { endpoint } });
			return 'Reminder off.';
		});

	const saveTime = () =>
		run(async () => {
			session.me = await api<Me>('/v2/reminder', { method: 'PUT', body: { time, tz: new Date().getTimezoneOffset() } });
			return `Reminder moved to ${time}.`;
		});

	const test = () =>
		run(async () => {
			const { sent } = await api<{ sent: number }>('/v2/push/test', { method: 'POST' });
			if (!sent) throw new Error('No device received it — turn the reminder off and on again.');
			return `Test sent to ${sent} device${sent === 1 ? '' : 's'}.`;
		});
</script>

<div>
	<p class="label-caps mb-2">Evening reminder</p>
	{#if !supported}
		<p class="text-sm text-muted">This browser does not support push notifications.</p>
	{:else if isIos && !standalone}
		<p class="text-sm text-muted">On iPhone and iPad reminders work only in the installed app: tap <span class="font-medium text-ink">Share → Add to Home Screen</span>, then open lexidrift from the icon and turn the reminder on there.</p>
	{:else if reminder && !reminder.available}
		<p class="text-sm text-muted">Reminders are not configured on the server yet.</p>
	{:else}
		<div class="flex flex-wrap items-center gap-2 text-sm">
			<input type="time" class="field w-28" bind:value={time} onchange={() => reminder?.enabled && saveTime()} disabled={busy} />
			{#if reminder?.enabled}
				<button class="btn" onclick={disable} disabled={busy}>Turn off</button>
				<button class="btn" onclick={test} disabled={busy}>Send a test</button>
			{:else}
				<button class="btn-primary" onclick={enable} disabled={busy}>Turn on</button>
			{/if}
		</div>
		<p class="mt-1 text-xs text-faint">A notification on this device when words are still due that evening — reviewing before sleep helps memory consolidate. Silent on days you are done.</p>
	{/if}
	{#if note}<p class="mt-2 text-sm {note.ok ? 'text-ok' : 'text-bad'}">{note.text}</p>{/if}
</div>
