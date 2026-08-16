import { McpAgent } from "agents/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { INSTRUCTIONS, SERVER_INFO, registerAll } from "./server.js";
import serverCard from "../server.json";

export class WoHMcp extends McpAgent {
  server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });

  async init(): Promise<void> {
    registerAll(this.server);
  }
}

const DISCOVERY = {
  name: SERVER_INFO.name,
  version: SERVER_INFO.version,
  description:
    "Read-only MCP server for the Wheel of Heaven corpus. " +
    "Streamable HTTP at /mcp (legacy SSE at /sse).",
  endpoint: "/mcp",
  api: "https://api.wheelofheaven.world/v1/",
  website: "https://www.wheelofheaven.world/",
  serverCard: "/.well-known/mcp/server-card.json",
  license: "CC0-1.0",
};

export default {
  fetch(request: Request, env: unknown, ctx: ExecutionContext): Response | Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp" || pathname.startsWith("/mcp/")) {
      return WoHMcp.serve("/mcp").fetch(request, env, ctx);
    }
    if (pathname === "/sse" || pathname.startsWith("/sse/")) {
      return WoHMcp.serveSSE("/sse").fetch(request, env, ctx);
    }
    // MCP registry domain verification (public key; namespace world.wheelofheaven.mcp/*)
    if (pathname === "/.well-known/mcp-registry-auth") {
      return new Response("v=MCPv1; k=ed25519; p=vgXutw0f2AR/2k6xVqdBUY6L5kUGhtLnZ2PRSiCsrxc=", {
        headers: { "content-type": "text/plain" },
      });
    }
    // Server card, served from the same server.json that is published to the
    // MCP registry so the two can never drift.
    if (pathname === "/.well-known/mcp/server-card.json" || pathname === "/.well-known/mcp.json") {
      return Response.json(serverCard, {
        headers: { "cache-control": "public, max-age=3600" },
      });
    }
    if (pathname === "/") {
      return Response.json(DISCOVERY);
    }
    // Everything else is a genuine 404. This matters for `/.well-known/oauth-*`
    // in particular: this server has no auth, so RFC 9728 / RFC 8414 discovery
    // must miss cleanly and let the client fall back to anonymous access. A
    // catch-all 200 here makes clients believe the resource is OAuth-protected.
    return Response.json({ error: "not_found", path: pathname }, { status: 404 });
  },
};
