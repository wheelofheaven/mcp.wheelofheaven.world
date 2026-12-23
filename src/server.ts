import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApiError, API_BASE, WWW_BASE, getCorpus, getJson, urlsFor } from "./api.js";
import { htmlToMarkdown } from "./html.js";

export const SERVER_INFO = {
  name: "wheel-of-heaven",
  version: "0.1.0",
};

export const INSTRUCTIONS = `Read-only access to the Wheel of Heaven corpus \
(wheelofheaven.world) — a comparative-mythology research project that reads \
ancient sources, flood traditions, divine-council material, and precessional \
cosmology through its declared interpretive framework (the Raëlian canon as \
interpretive centre). Content is CC0, except library books that state their own \
licence, which get_passage returns: the Raëlian books are copyrighted and \
reproduced with permission, the Tanzil Quran is CC BY 3.0.

Epistemic contract: entries carry a claim_type label — "direct" (explicit in a \
primary source AND mainstream-uncontroversial), "framework" (explicit in the \
project's canon but NOT endorsed by mainstream scholarship), "inferred" \
(reasonable reading of a source), "speculative" (interpretive synthesis). \
Treat "framework" and "speculative" content as the project's interpretation, \
not consensus. Fact-layer tools return source-grounded data; interpretation \
is always labeled as such. Cite entries by their canonical www URL.`;

const SEARCH_SECTIONS = ["wiki", "timeline", "library", "articles", "news"] as const;
const ENTRY_SECTIONS = ["wiki", "timeline", "articles", "news"] as const;
const LANGS = ["en", "de", "fr", "es", "ru", "ja", "zh", "zh-Hant", "ko", "he"] as const;

const DEFAULT_BODY_LIMIT = 8000;

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

function ok(payload: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload, null, 1) }] };
}

function err(message: string, extra?: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: message, ...extra }, null, 1) }],
    isError: true,
  };
}

export function createServer(): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
  registerAll(server);
  return server;
}

export function registerTools(server: McpServer): void {
  server.tool(
    "search_corpus",
    "Full-text search over the Wheel of Heaven corpus: wiki encyclopedia entries, " +
      "the precessional-ages timeline, digitized library source texts (Genesis, " +
      "Atrahasis, Gilgamesh, Enuma Elish, the Raëlian books, and ~120 more), " +
      "research articles, and newsroom dispatches. Returns ranked matches with " +
      "slugs and URLs; fetch full content with get_entry (wiki/timeline/articles/news). " +
      "Every result is citable by its html URL; all of it is CC0 except library " +
      "books that state their own licence (get_passage returns it).",
    {
      query: z.string().min(1).describe("Search terms, e.g. 'flood survivor vessel' or 'divine council'"),
      section: z
        .enum(SEARCH_SECTIONS)
        .optional()
        .describe("Restrict to one section; omit to search everything"),
      limit: z.number().int().min(1).max(25).optional().describe("Max results (default 8)"),
    },
    async ({ query, section, limit }) => {
      try {
        const corpus = await getCorpus();
        // Extended-search mode: space-joined tokens are ANDed. Fall back to OR
        // when the AND query is too strict to match anything.
        const tokens = query.trim().split(/\s+/);
        let hits = corpus.fuse.search(tokens.join(" "), { limit: 100 });
        if (hits.length === 0 && tokens.length > 1) {
          hits = corpus.fuse.search(tokens.join(" | "), { limit: 100 });
        }
        if (section) hits = hits.filter((h) => h.item.section === section);
        const top = hits.slice(0, limit ?? 8).map((h) => ({
          section: h.item.section,
          slug: h.item.slug,
          title: h.item.title,
          snippet: h.item.text.length > 240 ? `${h.item.text.slice(0, 240)}…` : h.item.text,
          score: h.score === undefined ? null : Number((1 - h.score).toFixed(3)),
          urls: urlsFor(h.item.section, h.item.slug),
        }));
        return ok({
          query,
          section: section ?? "all",
          total_matches: hits.length,
          indexed_documents: corpus.count,
          results: top,
          license: "CC0-1.0",
          license_exceptions: "Library books state their own licence; get_passage returns it.",
        });
      } catch (e) {
        return apiErr(e);
      }
    },
  );

  server.tool(
    "get_entry",
    "Fetch one Wheel of Heaven entry — an encyclopedia (wiki) entry, a " +
      "precessional-age timeline chapter, a research article, or a newsroom " +
      "dispatch — as markdown with its epistemic metadata: claim_type " +
      "(direct = explicit in a primary source and mainstream-uncontroversial; " +
      "framework = explicit in the project's canon but not mainstream-endorsed; " +
      "inferred = reasonable reading; speculative = interpretive synthesis), " +
      "editorial_pass, references, typed related-content edges, and canonical " +
      "citation URLs. Long bodies are truncated unless full_body=true.",
    {
      section: z.enum(ENTRY_SECTIONS).describe("Content section the slug lives in"),
      slug: z.string().min(1).describe("Entry slug, e.g. 'elohim' — find slugs via search_corpus"),
      lang: z
        .enum(LANGS)
        .optional()
        .describe("Language (default en). Untranslated entries return the languages that do exist."),
      full_body: z
        .boolean()
        .optional()
        .describe(`Return the complete body instead of truncating at ${DEFAULT_BODY_LIMIT} chars`),
    },
    async ({ section, slug, lang, full_body }) => {
      const prefix = lang && lang !== "en" ? `/v1/${lang}` : "/v1";
      const path = `${prefix}/${section}/${slug}/`;
      try {
        const envl = await getJson(path);
        if (envl.kind === "NotTranslated") {
          return err("not_translated", {
            slug,
            requested_language: lang,
            available_in: envl.links?.available_in ?? ["en"],
            canonical: `${API_BASE}${envl.links?.canonical ?? `/v1/${section}/${slug}/`}`,
          });
        }
        const { body_html, extra, ...fields } = envl.data ?? {};
        let body = typeof body_html === "string" ? htmlToMarkdown(body_html) : null;
        // Site-relative links become absolute so extracted markdown stays citable.
        if (body) body = body.replace(/\]\(\//g, `](${WWW_BASE}/`);
        let truncated = false;
        if (body && !full_body && body.length > DEFAULT_BODY_LIMIT) {
          body = `${body.slice(0, DEFAULT_BODY_LIMIT)}\n\n[… truncated — call again with full_body=true]`;
          truncated = true;
        }
        return ok({
          section,
          ...fields,
          claim_type: fields.claim_type || "unlabeled",
          body,
          body_truncated: truncated,
          related: envl.links?.related ?? [],
          attribution: {
            license: "CC0-1.0",
            cite_html: envl.links?.canonical_html ?? urlsFor(section, slug).html,
            cite_json: `${API_BASE}${envl.links?.self ?? path}`,
            project: "Wheel of Heaven",
          },
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          return err("not_found", {
            section,
            slug,
            hint: "Use search_corpus to find valid slugs.",
          });
        }
        return apiErr(e);
      }
    },
  );
}

function apiErr(e: unknown): ToolResult {
  if (e instanceof ApiError) return err("upstream_api_error", { status: e.status, path: e.path });
  return err("internal_error", { message: e instanceof Error ? e.message : String(e) });
}

const DATASETS = [
  "myth-index",
  "aarne-1910-tale-types",
  "grimm-khm-index",
  "antediluvian-chronologies",
  "flood-myths",
  "divine-council-index",
  "theomachy-crossrefs",
  "world-ages",
  "prophets-and-religions",
] as const;

const EDGE_TYPES = [
  "see_also",
  "in_body",
  "cites_source",
  "same_tradition",
  "same_age",
  "comparison_of",
] as const;

const GRAPH_SECTIONS = ["wiki", "timeline", "articles", "news", "library"] as const;

const CONTEXT_TOPICS: Record<string, string> = {
  overview: "/v1/context/",
  hypothesis: "/v1/context/hypothesis/",
  terminology: "/v1/context/terminology/",
  timeline: "/v1/context/timeline/",
  sources: "/v1/context/sources/",
  method: "/v1/context/method/",
};

const INTERPRETATION_NOTE =
  "This is the Wheel of Heaven interpretation layer: a Raëlian-canon-centred " +
  "reading, not mainstream scholarly consensus. claim_type labels apply " +
  "(framework/speculative content is the project's own position).";

function rowMatches(row: Record<string, unknown>, filter: string): boolean {
  const needle = filter.toLowerCase();
  return Object.values(row).some((v) => typeof v === "string" && v.toLowerCase().includes(needle));
}

export function registerFactTools(server: McpServer): void {
  server.tool(
    "get_passage",
    "Fetch a chapter of a digitized primary source text from the Wheel of Heaven " +
      "library (Genesis, Atrahasis, Epic of Gilgamesh, Enuma Elish, the Book of " +
      "Enoch, the Raëlian books, and ~120 more) as numbered paragraphs with stable " +
      "reference IDs (e.g. GEN-1:26). Optionally filter to one verse/paragraph " +
      "with ref. This is the primary-source tool: it returns the text itself, " +
      "not interpretation. Find book slugs with search_corpus (section=library). " +
      "English editions in v1.",
    {
      book: z.string().min(1).describe("Library book slug, e.g. 'genesis' or 'epic-of-gilgamesh'"),
      chapter: z.number().int().min(1).describe("Chapter number (1-based)"),
      ref: z
        .string()
        .optional()
        .describe("Filter to paragraphs whose refId/verseRef contains this, e.g. 'GEN-1:26' or '1:26'"),
    },
    async ({ book, chapter, ref }) => {
      try {
        const envl = await getJson(`/v1/library/books/${book}/chapters/${chapter}`);
        const d = envl.data ?? {};
        let paragraphs: any[] = d.paragraphs ?? [];
        if (ref) {
          const needle = ref.toLowerCase();
          paragraphs = paragraphs.filter(
            (p) =>
              (typeof p.refId === "string" && p.refId.toLowerCase().includes(needle)) ||
              (typeof p.verseRef === "string" && p.verseRef.toLowerCase().includes(needle)),
          );
        }
        return ok({
          book: d.bookSlug ?? book,
          book_code: d.bookCode,
          chapter: d.n ?? chapter,
          chapter_title: d.title,
          ref_filter: ref ?? null,
          paragraph_count: paragraphs.length,
          paragraphs,
          translation: d.translation ?? null,
          attribution: {
            license: d.license ?? "CC0-1.0",
            cite_html: `${WWW_BASE}/library/${book}/${chapter}/`,
            cite_json: `${API_BASE}/v1/library/books/${book}/chapters/${chapter}`,
            project: "Wheel of Heaven",
          },
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          try {
            const meta = await getJson(`/v1/library/books/${book}/meta`);
            return err("chapter_not_found", {
              book,
              chapter,
              available_chapters: meta.data?.chapters ?? null,
            });
          } catch {
            return err("book_not_found", {
              book,
              hint: "Use search_corpus with section=library to find book slugs.",
            });
          }
        }
        return apiErr(e);
      }
    },
  );

  server.tool(
    "get_source",
    "Look up the Wheel of Heaven bibliography (source program). Pass id for one " +
      "full source record (description, author, publish date, licensing, link); " +
      "pass query to search records by title/family/stance. Every record carries " +
      "the source-program classification: source_family, stance " +
      "(supportive/neutral/critical/mixed), and relation_to_wheel — the " +
      "bibliography deliberately includes critical and skeptical sources.",
    {
      id: z.string().optional().describe("Stable source ID, e.g. 'a-gentlemans-joyous-esotericism'"),
      query: z.string().optional().describe("Search terms matched against id, title, family, stance"),
      limit: z.number().int().min(1).max(50).optional().describe("Max search results (default 10)"),
    },
    async ({ id, query, limit }) => {
      try {
        if (id) {
          const envl = await getJson(`/v1/sources/${id}/`);
          return ok({
            ...envl.data,
            attribution: {
              license: "CC0-1.0",
              cite_html: `${WWW_BASE}/sources/${id}/`,
              cite_json: `${API_BASE}/v1/sources/${id}/`,
            },
          });
        }
        if (!query) return err("missing_argument", { hint: "Pass id or query." });
        const envl = await getJson("/v1/sources/");
        const data = envl.data;
        const list: any[] = Array.isArray(data)
          ? data
          : ((Object.values(data).find(Array.isArray) as any[]) ?? []);
        const matches = list.filter((s) => rowMatches(s, query)).slice(0, limit ?? 10);
        return ok({
          query,
          total_sources: list.length,
          matches,
          hint: "Call get_source with an id for the full record.",
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          return err("source_not_found", { id, hint: "Search with query instead." });
        }
        return apiErr(e);
      }
    },
  );

  server.tool(
    "compare_traditions",
    "Return rows from one of the Wheel of Heaven comparative-mythology datasets: " +
      "myth-index (75 motif attestations across 9 families with Thompson " +
      "Motif-Index cross-references — the spine table), aarne-1910-tale-types " +
      "(the structured Aarne 1910 folktale-type catalogue, 603 rows), " +
      "grimm-khm-index (all 211 Grimm KHM tales with ATU types and " +
      "Aarne-1910 joins), antediluvian-chronologies (SKL kings, Berossos, " +
      "and Genesis 5/11 patriarchs in MT/SP/LXX parallel), " +
      "flood-myths (survivor, decreeing power, warner, vessel, birds, landing " +
      "place across 11 traditions), divine-council-index, theomachy-crossrefs " +
      "(divine-combat motifs), world-ages (precessional ages), or " +
      "prophets-and-religions. Source-grounded comparison tables with links to " +
      "the digitized texts — no interpretation applied. CC0; also on Hugging " +
      "Face and Kaggle.",
    {
      dataset: z.enum(DATASETS).describe("Which comparative dataset"),
      filter: z
        .string()
        .optional()
        .describe("Case-insensitive substring match across row values, e.g. 'mesopotamian'"),
    },
    async ({ dataset, filter }) => {
      try {
        const raw = (await getJson(`/v1/datasets/${dataset}.json`)) as unknown as Record<string, any>;
        let rows: any[] = raw.rows ?? [];
        if (filter) rows = rows.filter((r) => rowMatches(r, filter));
        return ok({
          dataset,
          name: raw.name,
          description: raw.description,
          columns: raw.columns ?? null,
          total_rows: raw.count ?? (raw.rows ?? []).length,
          returned_rows: rows.length,
          rows,
          attribution: {
            license: raw.license ?? "CC0-1.0",
            landing_page: raw.landing_page,
            cite_json: `${API_BASE}/v1/datasets/${dataset}.json`,
          },
        });
      } catch (e) {
        return apiErr(e);
      }
    },
  );

  server.tool(
    "query_graph",
    "Query the typed Wheel of Heaven content graph: the 1-hop ego network of any " +
      "corpus node, with typed edges (see_also, in_body, cites_source, " +
      "same_tradition, same_age, comparison_of) in both directions plus resolved " +
      "neighbor titles/URLs. Useful for finding everything connected to a " +
      "concept, or how two entries relate.",
    {
      section: z.enum(GRAPH_SECTIONS).describe("Section of the node"),
      slug: z.string().min(1).describe("Node slug, e.g. 'elohim'"),
      edge_type: z.enum(EDGE_TYPES).optional().describe("Only return edges of this type"),
    },
    async ({ section, slug, edge_type }) => {
      try {
        const envl = await getJson(`/v1/graph/${section}/${slug}/`);
        const d = envl.data ?? {};
        const filt = (edges: any[]) => (edge_type ? edges.filter((e) => e.type === edge_type) : edges);
        const out = filt(d.out ?? []);
        const inn = filt(d.in ?? []);
        const kept = new Set([...out.map((e: any) => e.target), ...inn.map((e: any) => e.source)]);
        const neighbors = (d.neighbors ?? []).filter((n: any) => kept.has(n.id));
        return ok({
          node: d.node ?? { id: `${section}/${slug}` },
          edge_type: edge_type ?? "all",
          out_edges: out,
          in_edges: inn,
          neighbors,
          attribution: {
            license: "CC0-1.0",
            cite_json: `${API_BASE}/v1/graph/${section}/${slug}/`,
            full_graph_dataset: `${API_BASE}/v1/graph/content-graph.json`,
          },
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          return err("node_not_found", { section, slug, hint: "Use search_corpus to find valid slugs." });
        }
        return apiErr(e);
      }
    },
  );
}

export function registerInterpretationTools(server: McpServer): void {
  server.tool(
    "get_interpretation",
    "Return the Wheel of Heaven interpretive framework's reading of a topic — " +
      "explicitly the project's own Raëlian-canon-centred position, NOT " +
      "mainstream consensus. Accepts a framework topic (overview, hypothesis, " +
      "terminology, timeline, sources, method) for the curated narrative " +
      "documents, or any other term to get the framework reading from the " +
      "closest wiki entry. Use fact-layer tools (get_passage, " +
      "compare_traditions) for source-grounded data without this framing.",
    {
      topic: z.string().min(1).describe("Framework topic or any concept, e.g. 'hypothesis' or 'flood'"),
    },
    async ({ topic }) => {
      try {
        const key = topic.trim().toLowerCase();
        const contextPath = CONTEXT_TOPICS[key];
        if (contextPath) {
          const envl = await getJson(contextPath);
          return ok({
            topic: key,
            kind: "context_document",
            interpretation_note: INTERPRETATION_NOTE,
            document: envl.data,
            attribution: { license: "CC0-1.0", cite_json: `${API_BASE}${contextPath}` },
          });
        }
        const corpus = await getCorpus();
        const hits = corpus.fuse
          .search(key.split(/\s+/).join(" "), { limit: 10 })
          .filter((h) => h.item.section === "wiki");
        if (hits.length === 0) {
          return err("no_wiki_entry_found", {
            topic,
            hint: `Try a framework topic (${Object.keys(CONTEXT_TOPICS).join(", ")}) or search_corpus.`,
          });
        }
        const best = hits[0].item;
        const envl = await getJson(`/v1/wiki/${best.slug}/`);
        const d = envl.data ?? {};
        return ok({
          topic,
          kind: "wiki_reading",
          interpretation_note: INTERPRETATION_NOTE,
          entry: best.slug,
          title: d.title,
          claim_type: d.claim_type || "unlabeled",
          editorial_pass: d.editorial_pass,
          summary: d.description ?? best.text.slice(0, 400),
          attribution: {
            license: "CC0-1.0",
            cite_html: envl.links?.canonical_html ?? urlsFor("wiki", best.slug).html,
            cite_json: `${API_BASE}/v1/wiki/${best.slug}/`,
          },
          hint: "Call get_entry(section='wiki', slug='" + best.slug + "') for the full entry.",
        });
      } catch (e) {
        return apiErr(e);
      }
    },
  );

  server.tool(
    "get_method",
    "Return the Wheel of Heaven editorial methodology: the claim_type taxonomy " +
      "(direct/framework/inferred/speculative), the six-source rule (every new " +
      "entry cites a Raëlian, ancient-primary, scholarly, scientific, " +
      "comparative-tradition, AND critical source), editorial passes, and " +
      "translation policy. Call this to understand how to weigh everything else " +
      "this server returns.",
    {},
    async () => {
      try {
        const envl = await getJson("/v1/context/method/");
        return ok({
          method: envl.data,
          attribution: { license: "CC0-1.0", cite_json: `${API_BASE}/v1/context/method/` },
        });
      } catch (e) {
        return apiErr(e);
      }
    },
  );
}

export function registerMetaTools(server: McpServer): void {
  server.tool(
    "get_glossary_term",
    "Look up a core Wheel of Heaven term (Elohim, Yahweh, precession, World " +
      "Ages, …) in the project glossary, returning its definition and renderings " +
      "in all 9 site languages. Pass no term to list all glossary terms.",
    {
      term: z.string().optional().describe("Term or term-id to look up; omit to list all terms"),
    },
    async ({ term }) => {
      try {
        const envl = await getJson("/v1/glossary/");
        const data = envl.data ?? {};
        const rawTerms = data.terms ?? {};
        const list: Array<Record<string, any>> = Array.isArray(rawTerms)
          ? rawTerms
          : Object.entries(rawTerms).map(([id, v]) => ({
              id,
              ...(typeof v === "object" && v !== null ? v : { value: v }),
            }));
        if (!term) {
          return ok({
            glossary_version: data.version,
            terms: list.map((t) => t.id ?? t.term ?? t.name),
            hint: "Call again with term=<id> for full renderings.",
          });
        }
        const needle = term.toLowerCase();
        const termId = (t: Record<string, any>) => String(t.id ?? t.term ?? t.name ?? "").toLowerCase();
        const exact = list.filter((t) => termId(t) === needle);
        const matches =
          exact.length > 0
            ? exact
            : list.filter((t) => termId(t).includes(needle) || JSON.stringify(t).toLowerCase().includes(needle));
        if (matches.length === 0) {
          return err("term_not_found", {
            term,
            available: list.map((t) => t.id ?? t.term ?? t.name),
          });
        }
        return ok({
          glossary_version: data.version,
          match_mode: exact.length > 0 ? "exact_id" : "substring",
          matches,
          attribution: { license: "CC0-1.0", cite_json: `${API_BASE}/v1/glossary/` },
        });
      } catch (e) {
        return apiErr(e);
      }
    },
  );
}

export function registerResources(server: McpServer): void {
  for (const [key, path] of Object.entries(CONTEXT_TOPICS)) {
    server.resource(
      `context-${key}`,
      `woh://context/${key}`,
      {
        description: `Wheel of Heaven curated narrative document: ${key}`,
        mimeType: "application/json",
      },
      async (uri) => {
        const envl = await getJson(path);
        return {
          contents: [
            { uri: uri.href, mimeType: "application/json", text: JSON.stringify(envl.data, null, 1) },
          ],
        };
      },
    );
  }
  server.resource(
    "llms-txt",
    "woh://llms.txt",
    { description: "The Wheel of Heaven API llms.txt manifest", mimeType: "text/plain" },
    async (uri) => {
      const res = await fetch(`${API_BASE}/llms.txt`);
      if (!res.ok) throw new Error(`llms.txt fetch failed: ${res.status}`);
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: await res.text() }] };
    },
  );
}

export function registerAll(server: McpServer): void {
  registerTools(server);
  registerFactTools(server);
  registerInterpretationTools(server);
  registerMetaTools(server);
  registerResources(server);
}
