#!/usr/bin/env node
/**
 * Day of Action build entry point. Reads Ticket Tailor and the megasheet (or a fixture), writes
 * docs/day-of-action/data.json only when something changed, and prints one
 * status line: "no change", "content updated", "recompiled" or "closed".
 *
 *   Real run (CI):  TICKET_TAILOR_API_KEY, GOOGLE_SERVICE_ACCOUNT_B64, DOA_SHEET_ID, DOA_BUILD_SECRET [, ALLOW_SHRINK=true]
 *                   node scripts/build-day-of-action.mjs
 *   Local fixture:  node scripts/build-day-of-action.mjs --fixture tests/fixtures/day-of-action-sheet.json \
 *                     --out /tmp/doa-fixture.json [--now 2027-02-01T14:00:00Z] [--iterations 1000]
 *
 * DOA_WARNINGS_FILE, when set, receives the sheet warnings as a Markdown list.
 * Logic and log hygiene live in scripts/day-of-action/build.mjs.
 */
import { main } from './day-of-action/build.mjs';

process.exitCode = await main();
