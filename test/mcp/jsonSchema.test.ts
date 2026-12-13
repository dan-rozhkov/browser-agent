import { z } from "zod";
import { describe, expect, it } from "vitest";
import { listBrowserAgentMcpTools, zodToJsonSchema } from "../../src/mcp/index.js";

const TYPES = new Set(["object", "string", "number", "integer", "boolean", "array", "null"]);
const KEYS = new Set([
  "type", "properties", "required", "items", "enum", "const", "anyOf", "description",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems",
]);

/** Every node uses only known keywords with values of the right kind. */
function checkNode(node: unknown, path: string): void {
  expect(node && typeof node === "object" && !Array.isArray(node), path).toBe(true);
  const n = node as Record<string, unknown>;
  for (const key of Object.keys(n)) expect(KEYS.has(key), `${path}.${key}`).toBe(true);
  if (n.type !== undefined) expect(TYPES.has(n.type as string), `${path}.type`).toBe(true);
  if (n.properties) for (const [k, v] of Object.entries(n.properties as object)) checkNode(v, `${path}.properties.${k}`);
  if (n.required) {
    expect(Array.isArray(n.required)).toBe(true);
    for (const r of n.required as string[]) expect(Object.keys(n.properties as object)).toContain(r);
  }
  if (n.items) checkNode(n.items, `${path}.items`);
  if (n.anyOf) (n.anyOf as unknown[]).forEach((s, i) => checkNode(s, `${path}.anyOf[${i}]`));
}

describe("zodToJsonSchema", () => {
  it("emits valid JSON Schema for every tool", () => {
    for (const tool of listBrowserAgentMcpTools()) {
      checkNode(tool.inputSchema, tool.name);
      expect(JSON.parse(JSON.stringify(tool.inputSchema))).toEqual(tool.inputSchema);
    }
  });

  it("maps checks, optionality and descriptions", () => {
    const schema = zodToJsonSchema(
      z.object({
        n: z.number().int().min(1).max(5).describe("a number"),
        s: z.string().min(2).optional(),
        e: z.enum(["a", "b"]),
        l: z.array(z.boolean()).min(1).max(3).optional(),
        p: z.preprocess((v) => v, z.string()),
        x: z.number().positive(),
        u: z.string().nullable(),
      }),
    );
    expect(schema).toEqual({
      type: "object",
      properties: {
        n: { type: "integer", minimum: 1, maximum: 5, description: "a number" },
        s: { type: "string", minLength: 2 },
        e: { type: "string", enum: ["a", "b"] },
        l: { type: "array", items: { type: "boolean" }, minItems: 1, maxItems: 3 },
        p: { type: "string" },
        x: { type: "number", exclusiveMinimum: 0 },
        u: { anyOf: [{ type: "string" }, { type: "null" }] },
      },
      required: ["n", "e", "p", "x", "u"],
    });
  });
});
