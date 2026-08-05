export type StableIdRow = { id: string };

type StablePageResult<Row extends StableIdRow> = {
  data: Row[] | null;
  error: unknown;
};

/** Exhaust a PostgREST relation without relying on its max-row setting. */
export async function collectAllRowsByStableId<Row extends StableIdRow>(input: {
  loadPage: (
    afterId: string | null,
    pageSize: number
  ) => PromiseLike<StablePageResult<Row>>;
  pageSize?: number;
  maxPages?: number;
}): Promise<Row[]> {
  const pageSize = input.pageSize ?? 500;
  const maxPages = input.maxPages ?? 10_000;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 1000) {
    throw new TypeError("pageSize must be an integer between 1 and 1000");
  }
  if (!Number.isSafeInteger(maxPages) || maxPages < 1) {
    throw new TypeError("maxPages must be a positive integer");
  }

  const rows: Row[] = [];
  let afterId: string | null = null;
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
    const { data, error } = await input.loadPage(afterId, pageSize);
    if (error) {
      throw error instanceof Error ? error : new Error("stable page lookup failed");
    }
    if (!Array.isArray(data)) throw new Error("stable page lookup returned invalid data");
    if (data.length > pageSize) throw new Error("stable page lookup exceeded its page size");

    let priorId = afterId;
    for (const row of data) {
      if (!row || typeof row.id !== "string" || !row.id || (priorId && row.id <= priorId)) {
        throw new Error("stable page lookup returned an invalid id order");
      }
      priorId = row.id;
      rows.push(row);
    }

    if (data.length < pageSize) return rows;
    const nextId = data[data.length - 1]?.id ?? null;
    if (!nextId || nextId === afterId) throw new Error("stable page lookup did not advance");
    afterId = nextId;
  }

  throw new Error("stable page lookup exceeded its page safety bound");
}
