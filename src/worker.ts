import { McpAgent } from "agents/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { INSTRUCTIONS, SERVER_INFO, registerAll } from "./server.js";

export class WoHMcp extends McpAgent {
  server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });

  async init(): Promise<void> {
    registerAll(this.server);
  }
}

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
    return Response.json({
      name: SERVER_INFO.name,
      version: SERVER_INFO.version,
      description:
        "Read-only MCP server for the Wheel of Heaven corpus. " +
        "Streamable HTTP at /mcp (legacy SSE at /sse).",
      endpoint: "/mcp",
      api: "https://api.wheelofheaven.world/v1/",
      website: "https://www.wheelofheaven.world/",
      license: "CC0-1.0",
    });
  },
};
