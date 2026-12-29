import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createTravelServer } from "./server.js";

async function run() {
  const flags = process.argv.slice(2);
  if (flags.length !== 1 || !["--fixtures", "--live"].includes(flags[0])) {
    console.error("Select --fixtures for offline travel data or explicitly opt in with --live.");
    process.exitCode = 1;
    return;
  }

  // Provider modules are loaded after the stdio process opts out of Express dotenv loading.
  process.env.MAESTROMAP_MCP_STDIO = "1";
  const fixtureMode = flags[0] === "--fixtures";
  const services = fixtureMode ? (await import("./fixtures.js")).fixtureServices : undefined;
  const { providerDeadline } = await import("../utils/providerHttp.js");
  const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 16 * 1024 });
  const handle = serveStdio(() => createTravelServer({ services, timeoutMs: providerDeadline() }), {
    transport, onerror: () => console.error("MaestroMap MCP stdio encountered a protocol or transport error."),
  });
  const shutdown = () => {
    process.stdin.pause();
    void handle.close().catch(() => {
      console.error("MaestroMap MCP could not close its stdio connection.");
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

run().catch(() => {
  console.error("MaestroMap MCP could not start.");
  process.exitCode = 1;
});
