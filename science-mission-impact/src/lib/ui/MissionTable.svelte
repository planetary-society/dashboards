<script>
	// Default to earliest launch for analyzed missions and earliest inclusion for previews.
	// Cost is the prime-mission life-cycle cost (adjusted_lcc), never extended-mission spending.
	// Analysis rows follow the page's scope. The CSV includes both scopes, top 1% and indices.
	import Num from './Num.svelte';
	import Hint from './Hint.svelte';
	import { FOOTNOTES, noteText } from '$lib/copy/footnotes.js';
	import { scopeLabel } from '$lib/copy/window.js';
	import { exportUrl, methodsHref, missionHref, thumbSrc } from '$lib/paths.js';
	import { apDate, int, monthYear, weight, money } from '$lib/format.js';

	// rankable: false for a division too small to rank, which has no top-10% papers to show
	let { missions, slug, site, scope = 'full', rankable = true, awaiting = false } = $props();

	// Top-10% papers are the active window's measure; the lifetime view has no such column.
	const ranked = $derived(rankable && scope !== 'lifetime');

	let sort = $derived({ key: awaiting ? 'inclusion' : 'launch', dir: 1 });
	const order = $derived.by(() => {
		if (sort.dir === 1 && sort.key === 'inclusion') return ', earliest inclusion date first';
		if (sort.dir === 1 && sort.key === 'launch') return ', earliest launch first';
		return '';
	});

	const value = {
		name: (m) => m.name.toLowerCase(),
		launch: (m) => m.dates?.launch ?? null,
		primeEnd: (m) => m.dates?.primeEnd ?? null,
		type: (m) => m.type?.toLowerCase() ?? null,
		cost: (m) => m.cost,
		papers: (m) => m[scope].papers,
		citations: (m) => m[scope].citations,
		top: (m) => m[scope].top10,
		inclusion: (m) => m.inclusion?.date ?? null
	};

	function sorted(list) {
		const get = value[sort.key];
		return list.slice().sort((a, b) => {
			const va = get(a);
			const vb = get(b);
			if (va == null && vb == null) return a.name.localeCompare(b.name);
			if (va == null) return 1;
			if (vb == null) return -1;
			if (va < vb) return -sort.dir;
			if (va > vb) return sort.dir;
			return a.name.localeCompare(b.name);
		});
	}

	const rows = $derived(sorted(missions));
	const maxTop = $derived(Math.max(1e-9, ...missions.map((m) => m[scope].top10 ?? 0)));

	function setSort(key) {
		sort = sort.key === key ? { key, dir: -sort.dir } : { key, dir: ['name', 'launch', 'primeEnd', 'cost', 'inclusion'].includes(key) ? 1 : -1 };
	}
	const ariaSort = (key) => (sort.key !== key ? 'none' : sort.dir === 1 ? 'ascending' : 'descending');

</script>

{#snippet th(key, label, cls = '', notes = null)}
	<th class={cls} aria-sort={ariaSort(key)}>
		<span class="head"><button type="button" onclick={() => setSort(key)}>
			{label}<span class="arrow" aria-hidden="true">{sort.key === key ? (sort.dir === 1 ? '↑' : '↓') : ''}</span>
		</button>{#if notes}<Hint {label} text={noteText(notes, site, scope)} href={methodsHref(FOOTNOTES[notes[0]].anchor)} />{/if}</span>
	</th>
{/snippet}

{#if !awaiting}
	<div class="tools">
		<a class="link" href={exportUrl(`${slug}-missions.csv`)} download>Download CSV</a>
	</div>
{/if}

<table class:awaiting>
	<caption class="sr-only">{awaiting ? 'Missions awaiting inclusion' : 'Missions'} — {scopeLabel(scope)}{order}</caption>
	<thead>
		<tr>
			<th class="thumb"><span class="sr-only">Image</span></th>
			{@render th('name', 'Mission', 'name')}
			{@render th('launch', 'Launch', 'num wide')}
			{#if awaiting}{@render th('primeEnd', 'Prime mission end', 'num wide')}{/if}
			{@render th('type', 'Type', 'type wide')}
			{@render th('cost', `LCC (${site.costBaseYear} $)`, 'num mid', ['cost'])}
			{@render th('papers', 'Publications', ranked ? 'num mid' : 'num', ['publications'])}
			{@render th('citations', 'Citations', 'num', ['citations'])}
			{#if ranked}{@render th('top', 'Top-10% papers', 'num top', ['top10', 'shared'])}{/if}
			{#if awaiting}{@render th('inclusion', 'Inclusion date', 'num inclusion')}{/if}
		</tr>
	</thead>
	<tbody>
		{#each rows as m (m.id)}
			{@const top = m[scope].top10}
			<tr class="row">
				<td class="thumb">
					{#if m.hasThumb}<img src={thumbSrc(m.id)} alt="" width="32" height="32" loading="lazy" />{:else}<span class="blank"></span>{/if}
				</td>
				<td class="name">
					<a href={missionHref(slug, m.id, scope)}>{m.name}</a>{#if m.shortfall}{' '}<span class="tag">{m.status[0] + m.status.slice(1).toLowerCase()}</span>{/if}
					<span class="sub meta">{money(m.cost)}, {m.launchYear ?? '—'}</span>
				</td>
				<td class="num wide"><Num value={m.launchYear ?? '—'} /></td>
				{#if awaiting}
					<td class="num wide">{#if m.dates?.primeEnd}<time datetime={m.dates.primeEnd}>{monthYear(m.dates.primeEnd)}</time>{:else}—{/if}</td>
				{/if}
				<td class="type wide">{m.type ?? '—'}</td>
				<td class="num mid"><Num value={money(m.cost)} /></td>
				<td class={ranked ? 'num mid' : 'num'}><Num value={int(m[scope].papers)} /></td>
				<td class="num"><Num value={int(m[scope].citations)} /></td>
				{#if ranked}
					<td class="num top">
						<span class="bar" style:width="{((top ?? 0) / maxTop) * 100}%"></span>
						<span class="topv" class:nil={!top}><Num value={top == null ? '—' : weight(top)} /></span>
					</td>
				{/if}
				{#if awaiting}
					<td class="num inclusion">{#if m.inclusion?.date}<time datetime={m.inclusion.date}>{apDate(m.inclusion.date)}</time>{:else}Not yet known{/if}</td>
				{/if}
			</tr>
		{/each}
	</tbody>
</table>

<style>
	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: flex-end;
		gap: 8px 24px;
		margin-bottom: 8px;
	}

	.tools .link {
		min-height: 44px;
		color: var(--neptune-mid);
		font-size: 14px;
		text-decoration: underline;
		text-underline-offset: 3px;
	}

	table {
		width: 100%;
		border-collapse: collapse;
		font-size: 14px;
		line-height: 20px;
	}

	thead th {
		text-align: left;
		font-weight: 400;
		font-size: 12px;
		color: var(--soil);
		padding: 0 12px 6px 0;
		white-space: nowrap;
		vertical-align: bottom;
	}

	/* The sort button is a flex box; the "i" beside it has to share its line. */
	.head {
		display: inline-flex;
		align-items: center;
	}

	thead button {
		min-height: 44px;
		display: flex;
		align-items: center;
		gap: 4px;
		color: inherit;
	}

	thead button:hover,
	th[aria-sort='ascending'] button,
	th[aria-sort='descending'] button {
		color: var(--white);
	}

	.arrow {
		display: inline-block;
		width: 10px;
	}

	.num {
		text-align: right;
	}

	thead .num .head {
		justify-content: flex-end;
	}

	thead .num button {
		flex-direction: row-reverse;
	}

	thead tr {
		border-bottom: 1px solid var(--shadow);
	}

	.row {
		position: relative;
	}

	.row td {
		padding: 8px 12px 8px 0;
		vertical-align: middle;
		border-bottom: 1px solid var(--band);
	}

	.row:hover td {
		background: var(--row-hover);
	}

	/* the whole row is the link */
	.name a {
		color: var(--white);
		font-weight: 500;
	}

	.name a::after {
		content: '';
		position: absolute;
		inset: 0;
	}

	.row:hover .name a {
		text-decoration: underline;
		text-decoration-color: var(--neptune);
	}

	.thumb {
		width: 44px;
	}

	.thumb img,
	.blank {
		display: block;
		width: 32px;
		height: 32px;
		background: var(--square);
		filter: grayscale(1);
	}

	/* one unbreakable box, so "Partial success" never splits its border across two lines */
	.tag {
		display: inline-block;
		margin-left: 6px;
		padding: 0 4px;
		border: 1px solid var(--flame);
		color: var(--flame);
		font-size: 11px;
		line-height: 14px;
		white-space: nowrap;
		vertical-align: 1px;
	}

	/* cost and launch year under the name, once their own columns are gone */
	.sub {
		display: none;
	}

	/* mission types run to "Pointed Observatory"; the column takes what it needs and no more */
	.type {
		max-width: 160px;
		color: var(--dust);
	}

	.row .type {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.top {
		position: relative;
		width: 200px;
	}

	.bar {
		position: absolute;
		right: 64px;
		top: 50%;
		height: 8px;
		max-width: calc(100% - 76px);
		transform: translateY(-50%);
		background: var(--neptune);
	}

	.topv.nil {
		color: var(--soil);
	}

	.inclusion {
		width: 130px;
	}

	@media (max-width: 860px) {
		.wide {
			display: none;
		}

		.top {
			width: 96px;
		}

		.bar {
			display: none;
		}
	}

	@media (max-width: 560px) {
		.awaiting .thumb {
			display: none;
		}

		.inclusion {
			width: 84px;
		}

		.mid {
			display: none;
		}

		.sub {
			display: block;
		}

		/* the tag gets its own line under the name, left-aligned like the cost line below it */
		.tag {
			display: block;
			width: fit-content;
			margin: 3px 0;
		}

		thead th {
			white-space: normal;
			padding-right: 8px;
		}

		.row td {
			padding-right: 8px;
		}

		.top {
			width: auto;
		}
	}
</style>
