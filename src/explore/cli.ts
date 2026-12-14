#!/usr/bin/env node
// browser-agent-explore: the bin. Parses the arguments, runs `runExplore`, prints the report path.
import { readFile } from "node:fs/promises";
import { parseExploreArgs, EXPLORE_USAGE } from "./args.js";
import { runExplore } from "./run.js";

async function main(argv: string[]): Promise<number> {
  const parsed = parseExploreArgs(argv);
  if ("help" in parsed) {
    process.stdout.write(EXPLORE_USAGE);
    return 0;
  }
  if ("error" in parsed) {
    process.stderr.write(`browser-agent-explore: ${parsed.error}\n\n${EXPLORE_USAGE}`);
    return 2;
  }
  let context: string | undefined;
  if (parsed.contextFile) {
    try {
      context = await readFile(parsed.contextFile, "utf8");
    } catch (e) {
      process.stderr.write(`browser-agent-explore: cannot read --context ${parsed.contextFile}: ${e instanceof Error ? e.message : String(e)}\n`);
      return 2;
    }
  }
  const abort = new AbortController();
  process.once("SIGINT", () => abort.abort());
  process.once("SIGTERM", () => abort.abort());
  const result = await runExplore({
    changedSince: parsed.changedSince,
    ...(parsed.url ? { url: parsed.url } : {}),
    ...(parsed.out ? { out: parsed.out } : {}),
    ...(parsed.max !== undefined ? { max: parsed.max } : {}),
    ...(parsed.concurrency !== undefined ? { concurrency: parsed.concurrency } : {}),
    ...(context !== undefined ? { context } : {}),
    ...(parsed.confirmFailures === false ? { confirmFailures: false } : {}),
    signal: abort.signal,
    log: (line) => process.stderr.write(`${line}\n`),
  });
  if (result.exitCode === 2) process.stderr.write(`browser-agent-explore: could not run: ${result.report.message ?? "unknown error"}\n`);
  if (result.reportPath) process.stdout.write(`${result.reportPath}\n`);
  else process.stderr.write(`browser-agent-explore: could not write the report to ${result.outDir}: ${result.writeError}\n`);
  return result.exitCode;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`browser-agent-explore: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
    process.exitCode = 2;
  },
);
