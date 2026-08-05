import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

// Node-only entry point; the shared tsconfig carries Workers types, so the
// one Node global used here is declared locally instead of pulling @types/node.
declare const process: { exit(code: number): never };

async function main(): Promise<void> {
  const server = createServer();
  await server.connect(new StdioServerTransport());
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
