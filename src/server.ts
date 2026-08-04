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
interpretive centre). All content is CC0.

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
  registerTools(server);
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
      "Every result is CC0 and citable by its html URL.",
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
