// `@sideform/browser-agent/mcp`: a stdio MCP server that gives a coding agent a live
// browser (the seven browse tools, QA checks, screenshots and videos saved as files).
// Node only; peer: playwright-core. The bin `browser-agent-mcp` runs it on stdin/stdout.
export {
  startBrowserAgentMcpServer,
  SUPPORTED_PROTOCOL_VERSIONS,
  type BrowserAgentMcpOptions,
  type BrowserAgentMcpServer,
} from "./server.js";
export { BROWSER_AGENT_MCP_TOOL_NAMES, listTools as listBrowserAgentMcpTools } from "./tools.js";
export { zodToJsonSchema, type JsonSchema } from "./jsonSchema.js";
