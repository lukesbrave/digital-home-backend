# Money and fulfilment — Starter 3

The Money page at `/crm/money` (Money in the sidebar) shows what the Home sells,
recent orders, invoices and client projects in the member's own Home. From it a
member can add a product, put it on sale or hide it, and move a project to its
next stage. Invoices are raised by the member's agent or through the API. The
page reads the same payment and fulfilment APIs that agents use, so nothing on
it needs Stripe until the member wants hosted checkout.

Releases 3.0.0 and 3.0.1 shipped these APIs without the page. A Home that built
its own Money screen in the meantime keeps it: the upgrade lists the file for a
by-hand comparison and never replaces it (see "Optional payment interfaces" in
UPGRADE-3.md). Migration 006 is
additive; existing table-name collisions stop for a reviewed adoption. Payouts
have a schema only; no automatic transfers.

Money records can be managed without Stripe. Hosted checkout and invoice sending
require the member's STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET, configured
through their existing secure setup. No credentials are supplied by this starter.
`/api/webhooks/stripe` verifies the raw body signature, claims provider events,
retries failed processing and deduplicates deliveries. Test events do not affect
a live Home unless explicitly allowed. Local tests use synthetic signatures and
fake Stripe transport. Maintainer acceptance also exercises a real Stripe test
account. Every member still needs their own test-mode checkout/webhook proof.

Owner-requested `/api/crm/fulfilment` POST `{action:"seed"}` adds missing onboarding,
project-stage and delivery-review recipes as drafts. Repeating setup preserves
existing email copy, workflow steps/status and onboarding selection. Nothing is
automatically enabled. Existing CRM safe mode continues to simulate email.
Winning a deal creates at most one project. Completing all deliverables adds the
`delivered` tag while retaining other tags. Project names are snapshotted into
workflow context for emails, without overwriting the lead's custom fields.

Route scopes are in `/api/home/guide`. Checkout-only keys cannot read Money or
send invoices. Approval advice in the guide is an agent instruction, not a new
server-side payment-approval queue. MCP proposals and owner Approvals handle
only their documented action kinds; they do not approve financial operations.
