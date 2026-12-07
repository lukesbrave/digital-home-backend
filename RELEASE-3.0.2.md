# Starter 3.0.2 — the Money page

Pair backend and frontend `v3.0.2`. Verify both GitHub releases are published
before selecting them; a preparation branch is not a release. The immutable
3.0.0 and 3.0.1 releases remain available.

The backend gains a Money page at `/crm/money`, with Money in the sidebar between
Pipeline and Analytics. It shows what the Home sells, recent orders, invoices and
client projects. From it the owner can add a product, put it on sale or hide it,
and move a project to its next stage. Invoices are still raised by the owner's
agent or through the API. The page reads the payment and fulfilment APIs that
3.0.0 introduced, so records can be managed before Stripe is connected; hosted
checkout and invoice sending still need the member's own Stripe keys (MONEY.md).

No new SQL migration, setting, dependency or database schema change. The 19
paired migration files and checksums are those of 3.0.1. The frontend application
is unchanged; its 3.0.2 carries the paired version files and guides only. There
is still no bundled Approvals screen.

Existing Homes are not automatically changed. On an upgrade the page is checked
out where the Home has no file at `src/app/crm/money/page.tsx`. A Home that built
its own Money screen there keeps it: the upgrade lists the file for a by-hand
comparison and never replaces it. The Money item reaches the sidebar through the
usual reviewed merge of `src/components/sidebar.tsx`.

Validation: payment and fulfilment tests, Starter 3 preservation and contract
tests, upgrade tests, paired fresh-install checks, TypeScript and both production
builds. A dry run of the scripted upgrade from 3.0.1 was rehearsed on two
throwaway Homes: one without a Money page (the page is checked out) and one with
its own page and an edited sidebar (both are listed for a by-hand merge, neither
is replaced). The page was exercised in a local browser against a stand-in database
with synthetic rows (list, add a product, put a product on sale). The same page
file has run in the maintainer's own Home since October 2026. These checks do
not constitute a hosted fresh installation, a native Buzz hiring session, a real
Stripe account or a deployed Worker for this release.
