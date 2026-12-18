/**
 * Row paging for tallies.
 *
 * PostgREST caps every row fetch at 1000 rows regardless of `.limit()`, and it
 * does so silently — no error, no flag. Any count built by fetching rows and
 * tallying them in JS therefore reports a slice of the newest rows once a table
 * passes 1000, which is how the workflows API came to report 46 sends for a
 * workflow that had sent 1,364.
 *
 * Page with `.range()` instead. Ordering must be deterministic or rows repeat
 * and go missing across pages, so callers order by a unique column (`id`).
 */

type PageResult<T> = { data: T[] | null; error: { message: string } | null };
type CountResult = { count: number | null; error: { message: string } | null };

/** Rows past this are a signal to aggregate in Postgres, not to page harder. */
const MAX_PAGES = 100;
const PAGE_SIZE = 1000;

/** PostgREST `db-max-rows`. A read returning exactly this many is suspect. */
export const PAGE_CAP = PAGE_SIZE;

/**
 * Name the row type (`fetchAllRows<Row>(…)`) when the generated database types
 * are looser than the rows really are, for example a `created_at` that has a
 * default but no NOT NULL. Leave it off to get the query's own row type.
 */
export async function fetchAllRows<T = never, R = unknown>(
  page: (from: number, to: number) => PromiseLike<PageResult<R>>,
  label = "rows"
): Promise<([T] extends [never] ? R : T)[]> {
  const out: ([T] extends [never] ? R : T)[] = [];
  for (let p = 0; p < MAX_PAGES; p++) {
    const from = p * PAGE_SIZE;
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`${label}: ${error.message}`);
    if (!data) break;
    out.push(...(data as typeof out));
    if (data.length < PAGE_SIZE) return out;
  }
  throw new Error(
    `${label}: exceeded ${MAX_PAGES * PAGE_SIZE} rows — move this tally to a Postgres aggregate`
  );
}

/**
 * Exact count without transferring any rows. Prefer this over fetching rows to
 * `.length` them — pair with `select("id", { count: "exact", head: true })`.
 */
export async function countRows(label: string, query: PromiseLike<CountResult>): Promise<number> {
  const { count, error } = await query;
  if (error) throw new Error(`${label}: count failed: ${error.message}`);
  return count || 0;
}

/**
 * Assert a DELIBERATELY bounded read did not quietly start truncating.
 *
 * Returns the rows so it can wrap a result inline. Throws outside production
 * (so it surfaces in dev and CI) and logs in production, where a wrong number
 * beats a 500 on a dashboard. Silence is what let this class of bug survive.
 */
export function guardRows<T>(
  label: string,
  rows: T[] | null | undefined,
  opts: { cap?: number } = {}
): T[] {
  const out = rows || [];
  const cap = Math.min(opts.cap ?? PAGE_CAP, PAGE_CAP);
  if (out.length >= cap) {
    const message =
      `${label}: read returned ${out.length} rows, at the ${cap}-row cap — it is ` +
      `almost certainly truncated and anything derived from it is wrong. ` +
      `Use countRows() or fetchAllRows().`;
    if (process.env.NODE_ENV !== "production") throw new Error(message);
    console.error(message);
  }
  return out;
}

type RpcError = { code?: string; message: string };
type RpcClient = {
  rpc: (
    fn: string,
    args?: Record<string, unknown>
  ) => PromiseLike<{ data: unknown; error: RpcError | null }>;
};

/**
 * Call a Postgres function absent from the generated `Database["Functions"]`
 * map. `src/types/database.ts` must stay byte-identical with the Frontend repo
 * (see CLAUDE.md), so the aggregates in `004_crm_aggregates.sql` are not
 * declared there. This confines the one needed cast to a single place.
 */
export function rpc<T>(
  supabase: unknown,
  fn: string,
  args?: Record<string, unknown>
): PromiseLike<{ data: T | null; error: RpcError | null }> {
  return (supabase as RpcClient).rpc(fn, args) as PromiseLike<{
    data: T | null;
    error: RpcError | null;
  }>;
}

/**
 * True when an RPC failed only because the function is not deployed yet. Lets
 * callers prefer a database-side aggregate and fall back to an exact paged scan
 * until the migration is applied.
 */
export function isMissingFunction(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === "PGRST202") return true;
  const m = (error.message || "").toLowerCase();
  return m.includes("could not find the function") || m.includes("does not exist");
}
