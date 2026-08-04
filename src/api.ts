import Fuse from "fuse.js";

export const API_BASE = "https://api.wheelofheaven.world";
export const WWW_BASE = "https://www.wheelofheaven.world";

/** Every /v1/ endpoint emits the {apiVersion, kind, metadata, data, links} envelope. */
export interface Envelope {
  apiVersion: string;
  kind: string;
  metadata?: Record<string, unknown>;
  data: any;
  links?: Record<string, any>;
  flat?: SearchDoc[];
}

export interface SearchDoc {
  type: string;
  slug: string;
  title: string;
  text: string;
}

export interface CorpusDoc {
  section: "wiki" | "timeline" | "library" | "articles" | "news";
  slug: string;
  title: string;
  text: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public path: string,
  ) {
    super(`API request failed: ${status} for ${path}`);
  }
}

export async function getJson(path: string): Promise<Envelope> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { accept: "application/json" },
    cf: { cacheEverything: true, cacheTtl: 3600 },
  } as RequestInit);
  if (!res.ok) throw new ApiError(res.status, path);
  return res.json() as Promise<Envelope>;
}

// The search corpus is small (~600 KB across three index fetches) and changes
// only on API deploys, so one in-memory copy per isolate with a 1h TTL matches
// the API's own edge-cache policy.
const CORPUS_TTL_MS = 3600_000;

interface CorpusCache {
  fuse: Fuse<CorpusDoc>;
  count: number;
  fetchedAt: number;
}

let corpusCache: CorpusCache | null = null;

const FLAT_TYPE_TO_SECTION: Record<string, CorpusDoc["section"]> = {
  wiki: "wiki",
  timeline: "timeline",
  book: "library",
};

export async function getCorpus(): Promise<CorpusCache> {
  if (corpusCache && Date.now() - corpusCache.fetchedAt < CORPUS_TTL_MS) {
    return corpusCache;
  }
  const [search, articles, news] = await Promise.all([
    getJson("/v1/search/"),
    getJson("/v1/articles/"),
    getJson("/v1/news/"),
  ]);

  const docs: CorpusDoc[] = [];
  for (const d of search.flat ?? []) {
    const section = FLAT_TYPE_TO_SECTION[d.type];
    if (section) docs.push({ section, slug: d.slug, title: d.title, text: d.text ?? "" });
  }
  const indexEntries = (env: Envelope): any[] =>
    Array.isArray(env.data) ? env.data : ((Object.values(env.data).find(Array.isArray) as any[]) ?? []);
  for (const a of indexEntries(articles)) {
    docs.push({ section: "articles", slug: a.slug, title: a.title, text: a.description ?? "" });
  }
  for (const n of indexEntries(news)) {
    docs.push({ section: "news", slug: n.slug, title: n.title, text: n.description ?? "" });
  }

  const fuse = new Fuse(docs, {
    keys: [
      { name: "title", weight: 0.6 },
      { name: "text", weight: 0.3 },
      { name: "slug", weight: 0.1 },
    ],
    includeScore: true,
    threshold: 0.4,
    ignoreLocation: true,
    useExtendedSearch: true,
  });

  corpusCache = { fuse, count: docs.length, fetchedAt: Date.now() };
  return corpusCache;
}

export function urlsFor(section: CorpusDoc["section"], slug: string): { json: string; html: string } {
  if (section === "library") {
    return {
      json: `${API_BASE}/v1/library/books/${slug}/`,
      html: `${WWW_BASE}/library/${slug}/`,
    };
  }
  return {
    json: `${API_BASE}/v1/${section}/${slug}/`,
    html: `${WWW_BASE}/${section}/${slug}/`,
  };
}
