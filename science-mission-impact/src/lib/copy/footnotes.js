// One registry for every chart footnote, so a term is defined once and the same way everywhere.
// Entries are functions of the run's window policy (plus fullPolicy, asOf, costBaseYear,
// referenceCost and the page's scope) so no number is typed into copy. `anchor` is the section of /methods that explains it.

import { apDate, moneyWords, spell } from '../format.js';
import { calendarYears, fullWindowLabel, fullWindowText, ordinal } from './window.js';

export const FOOTNOTES = {
	top10: {
		anchor: '',
		text: () =>
			'Top-10% papers: the 10% most-cited papers from this division’s missions, all publication years ranked together. They mark the results other scientists used most.'
	},
	top1: {
		anchor: '',
		text: () => 'Top-1% papers: the 1% most-cited papers from this division’s missions within the selected window, all publication years ranked together.'
	},
	full: {
		anchor: 'windows',
		text: (p) =>
			`${fullWindowLabel}: ${fullWindowText(p.fullPolicy, p.asOf)} Citations from peer-reviewed articles count from the year a paper appeared through the ${ordinal(p.fullPolicy.citationYears)} calendar year after it (${calendarYears(p.fullPolicy)} calendar years in all).`
	},
	lifetime: {
		anchor: 'windows',
		text: () =>
			'Lifetime includes all tracked publications and their citations from qualifying peer-reviewed articles to date. Older papers have had longer to collect citations.'
	},
	shared: {
		anchor: '',
		text: () =>
			'A paper naming several missions is split evenly among the missions in this division that claim it, so counts can be fractional.'
	},
	publications: {
		anchor: 'mission-papers',
		text: () =>
			'Tracked publications: peer-reviewed papers we found that name the mission or its instruments in their titles, abstracts, or keywords. Papers that used the data without naming it are missed.'
	},
	cost: {
		anchor: 'cost',
		text: (p) =>
			`Life-cycle cost: NASA’s reported cost to build, launch, and operate a mission through its prime mission, plus documented partner contributions, in ${p.costBaseYear} dollars. Extended missions are not included.`
	},
	mindex: {
		anchor: '',
		text: (p) =>
			p.scope === 'lifetime'
				? `m-index: a mission’s h-index divided by the years since its first peer-reviewed paper. It falls every Jan. 1, even when nothing else changes; the figure shown is as of ${apDate(p.asOf)}. It also discounts the long operating life that larger missions paid for.`
				: 'm-index: the window’s h-index divided by the window’s length in years. It discounts the long operating life that larger missions paid for.'
	},
	hindex: {
		anchor: '',
		text: (p) =>
			p.scope === 'lifetime'
				? 'h-index: the largest h such that h papers have at least h citations each. It only grows with time, so older missions score higher.'
				: 'h-index: the largest h such that h of the window’s papers have at least h citations each, counting each paper’s citations only over its citation window.'
	},
	gindex: {
		anchor: '',
		text: (p) =>
			`g-index: the largest g for which the g most-cited papers together hold at least g² citations. Like the h-index, but it lets the most-cited papers count for more.${p.scope === 'lifetime' ? '' : ' Here, over the window’s papers and their windowed citations.'}`
	},
	tori: {
		anchor: 'citations',
		text: () =>
			'Total research impact (tori) counts lifetime citations from qualifying articles outside the mission’s own set of papers. Each citation gets less weight as the cited paper’s author count or the citing article’s reference count grows.'
	},
	riq: {
		anchor: 'citations',
		text: () =>
			'The research impact quotient (riq) is 1,000 times the square root of lifetime tori divided by the number of calendar years from the first tracked paper through the last, including both years. The result is rounded down.'
	},
	small: {
		anchor: '',
		text: (p) =>
			`Small missions: a life-cycle cost of ${moneyWords(p.referenceCost)} or less, in ${p.costBaseYear} dollars. The line is our choice, not a NASA category.`
	},
	perDollar: {
		anchor: 'cost',
		text: () =>
			`Citations per ${moneyWords(100)}: the missions’ citations in the window chosen above, divided by their total cost. Costs cover the prime mission only.`
	},
	perDollarChart: {
		anchor: 'running-averages',
		text: () =>
			`Each square is a mission at its cost and its citations per ${moneyWords(100)}, both on log scales. The running average combines mission rates across a broad range of nearby costs, giving closer missions more weight. Missions with no citations remain included and sit on the bottom row. Shading shows a 95% interval for the average at each cost.`
	},
	failed: {
		anchor: '',
		text: () => 'Lost outright, or a partial failure or partial success. A lost mission counts as zero science; a partial one counts what it published.'
	},
	citations: {
		anchor: 'citations',
		text: (p) =>
			p.scope === 'lifetime'
				? 'We count citations from qualifying peer-reviewed articles through the snapshot date. Older missions have had longer to collect them.'
				: `We count citations from qualifying peer-reviewed articles in each paper’s publication year and the ${spell(p.fullPolicy.citationYears)} years after it.`
	},
	meanCitations: {
		anchor: 'windows',
		text: () => 'Mean citations: total citations divided by tracked publications in the selected scope. One blockbuster paper can lift it.'
	},
	medianCitations: {
		anchor: 'windows',
		text: () =>
			'Median citations: the middle paper’s citation count in the selected scope; half the papers have more, half fewer. A single blockbuster sways it less than the mean.'
	},
	uncited: {
		anchor: 'windows',
		text: () => 'Uncited publications have no qualifying citations in the selected scope.'
	},
	affiliations: {
		anchor: '',
		text: () =>
			'We match SciX and OpenAlex affiliations to campuses and facilities in the 50 states and Washington, D.C., using the NCES IPEDS directory and a curated facility list. The world map also uses approximate Research Organization Registry locations, including U.S. organizations without a confirmed site and international departments whose parent institution is in the same country. Only papers in the selected scope are counted. A square counts a paper once, however many of its authors worked there.'
	},
	bibliography: {
		anchor: 'mission-papers',
		text: () =>
			'Mission teams may use different search methods, inclusion criteria, and update schedules, so this bibliography may differ from the publications tracked here.'
	}
};

/** What every FOOTNOTES text reads, from the page's `site` and the scope it shows. */
export const notePolicy = (site, scope = 'full') => ({
	fullPolicy: site.fullPolicy,
	asOf: site.asOf,
	costBaseYear: site.costBaseYear,
	referenceCost: site.referenceCost,
	scope
});

/** The joined text of footnotes `ids`, read against `site` in `scope`. */
export const noteText = (ids, site, scope) => ids.map((id) => FOOTNOTES[id].text(notePolicy(site, scope))).join(' ');
