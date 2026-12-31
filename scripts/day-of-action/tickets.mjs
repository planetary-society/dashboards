import { setTimeout as sleep } from 'node:timers/promises';
import { StopBuild } from './shape.mjs';

const ENDPOINT = 'https://api.tickettailor.com/v1/issued_tickets';
const INVALID = 'Ticket Tailor returned invalid or incomplete ticket data';

async function readPage(url, headers, deadline, request, wait) {
    for (let attempt = 0; ; attempt++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new StopBuild('Ticket Tailor retrieval timed out');
        let response;
        let delay = 1000 * 2 ** attempt;
        try {
            response = await request(url, {
                headers, redirect: 'manual', signal: AbortSignal.timeout(Math.min(10000, remaining))
            });
            if (response.status === 200) return await response.json();
        } catch (error) {
            if (error instanceof SyntaxError) throw new StopBuild(INVALID);
            if (attempt === 2) throw error;
        }
        if (response && response.status !== 200) {
            const { status } = response;
            await response.body?.cancel();
            if (status === 401 || status === 403) throw new StopBuild('Ticket Tailor authentication failed');
            const retryAfter = response.headers.get('Retry-After');
            if (status === 429 && retryAfter) delay = Number(retryAfter) * 1000;
            if (attempt === 2 || (status !== 429 && status < 500) ||
                !Number.isFinite(delay) || delay < 0 || Date.now() + delay >= deadline) {
                throw Object.assign(new Error(), { status });
            }
        }
        await wait(delay);
    }
}

/** Keep voids for email-wide cancellation and all addresses for the content leak guard. */
export async function fetchTickets(eventId, apiKey, request = fetch, wait = sleep) {
    const headers = {
        Accept: 'application/json',
        Authorization: 'Basic ' + Buffer.from(apiKey + ':').toString('base64')
    };
    const deadline = Date.now() + 90000;
    const seen = new Set();
    const tickets = [];
    const url = new URL(ENDPOINT);
    url.searchParams.set('event_id', eventId);
    url.searchParams.set('limit', '100');
    for (;;) {
        const page = await readPage(url.href, headers, deadline, request, wait);
        if (!Array.isArray(page?.data) || page.data.length > 100 || page.links?.next === undefined ||
            (seen.size && !page.data.length)) {
            throw new StopBuild(INVALID);
        }
        for (const ticket of page.data) {
            if (ticket?.event_id !== eventId || typeof ticket.id !== 'string' || !ticket.id.trim() || seen.has(ticket.id) ||
                !['valid', 'voided'].includes(ticket.status) ||
                (ticket.email !== null && typeof ticket.email !== 'string') ||
                (ticket.ticket_type_id !== null && typeof ticket.ticket_type_id !== 'string')) {
                throw new StopBuild(INVALID);
            }
            seen.add(ticket.id);
            tickets.push({
                email: ticket.email,
                firstName: ticket.first_name,
                voided: ticket.status === 'voided' && ticket.add_on_id == null,
                eligible: ticket.status === 'valid' && !!ticket.ticket_type_id && ticket.add_on_id == null
            });
        }
        if (page.links.next === null) return tickets;
        // Live links omit /v1. Only accept the last ticket's cursor, never follow a supplied URL.
        const next = page.links.next;
        if (typeof next !== 'string' || !URL.canParse(next, ENDPOINT)) throw new StopBuild(INVALID);
        const link = new URL(next, ENDPOINT);
        const cursor = link.searchParams.get('starting_after');
        if (link.origin !== url.origin || !/^\/(v1\/)?issued_tickets\/?$/.test(link.pathname) ||
            link.searchParams.get('event_id') !== eventId || !cursor || cursor !== page.data.at(-1)?.id) {
            throw new StopBuild(INVALID);
        }
        url.searchParams.set('starting_after', cursor);
    }
}
