import { McpAgent } from "agents/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { INSTRUCTIONS, SERVER_INFO, registerTools } from "./server.js";

export class WoHMcp extends McpAgent {
  server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });

  async init(): Promise<void> {
    registerTools(this.server);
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
