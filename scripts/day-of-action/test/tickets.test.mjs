import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchTickets } from '../tickets.mjs';

const ticket = {
    id: 'it_1', event_id: 'ev_123', ticket_type_id: 'tt_1', status: 'valid',
    first_name: 'Ada', email: 'ada@example.org', reservation: { seat: 'A' }, barcode: 'private'
};
const next = '/issued_tickets/?starting_after=it_1&event_id=ev_123&limit=100';
const page = (data, cursor = null) => Response.json({ data, links: { next: cursor } });
const run = (fetch, waits = []) => fetchTickets('ev_123', 'key', fetch, delay => waits.push(delay));

test('event-scoped pagination keeps seated tickets, screens add-ons and retains voided emails for leak checks', async () => {
    const urls = [];
    const result = await run((url, options) => {
        urls.push(url);
        assert.equal(options.headers.Authorization, 'Basic a2V5Og==');
        assert.equal(options.redirect, 'manual');
        return urls.length === 1 ? page([ticket], next) : page([
            { ...ticket, id: 'it_2', status: 'voided' },
            { ...ticket, id: 'it_3', add_on_id: 'ao_1' },
            { ...ticket, id: 'it_4', ticket_type_id: null }
        ]);
    });
    const base = 'https://api.tickettailor.com/v1/issued_tickets?event_id=ev_123&limit=100';
    assert.deepEqual(urls, [base, base + '&starting_after=it_1']);
    assert.deepEqual(result, [true, false, false, false].map((eligible, i) => ({
        email: ticket.email, firstName: 'Ada', eligible, voided: i === 1
    })));
});

test('invalid pages, foreign events, redirects, cursor loops and duplicate tickets never return partial results', async () => {
    for (const response of [
        new Response('{'), Response.json({ data: [ticket] }), page([]), page([ticket]),
        page([{ ...ticket, id: 'it_2', event_id: 'ev_456' }]),
        page([{ ...ticket, id: 'it_2', status: 'unknown' }]),
        page([{ ...ticket, id: 'it_2' }], next),
        page([{ ...ticket, id: 'it_2' }], 'https://example.com' + next.replace('it_1', 'it_2')),
        ...[302, 400, 401, 403, 404, 429].map(status => new Response('private', { status, headers: { 'Retry-After': '300' } }))
    ]) {
        let calls = 0;
        await assert.rejects(run(() => ++calls === 1 ? page([ticket], next) : response));
        assert.equal(calls, 2);
    }
});

test('honors Retry-After and retries transient errors at most twice', async () => {
    const waits = [];
    const responses = [
        new Response(null, { status: 429, headers: { 'Retry-After': '3' } }),
        new Response(null, { status: 503 }), page([ticket])
    ];
    assert.equal((await run(() => responses.shift(), waits)).length, 1);
    assert.deepEqual(waits, [3000, 2000]);
    let calls = 0;
    await assert.rejects(run(() => { calls++; throw new DOMException('timeout', 'TimeoutError'); }));
    assert.equal(calls, 3);
});

test('stops when no ticket has an email, but accepts one missing among others', async () => {
    const blank = { ...ticket, id: 'it_2', email: null };
    await assert.rejects(run(() => page([blank])), { name: 'StopBuild' });
    assert.equal((await run(() => page([ticket, blank]))).length, 2);
    assert.deepEqual(await run(() => page([])), []);
});
