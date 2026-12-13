// A small zod 3 -> JSON Schema converter for the MCP `tools/list` answer. It covers the
// zod kinds the browse tool schemas and `qa_assert` use (objects, strings, numbers,
// booleans, enums, literals, arrays, optional/nullable/default, unions and
// discriminated unions, and the effects of `preprocess`/`superRefine`). The checks that
// a JSON Schema cannot say (a `superRefine`, a preprocess) still run: the server
// validates each call with the zod schema itself. No dependency: the package already
// ships zod, and `zod-to-json-schema` is not one of its dependencies.
import type { ZodTypeAny } from "zod";

export type JsonSchema = Record<string, unknown>;

interface ZodCheck {
  kind: string;
  value?: number;
  inclusive?: boolean;
}

function withDescription(schema: JsonSchema, type: ZodTypeAny): JsonSchema {
  const description = type.description;
  return description ? { ...schema, description } : schema;
}

function numberSchema(checks: readonly ZodCheck[]): JsonSchema {
  const out: JsonSchema = { type: "number" };
  for (const c of checks) {
    if (c.kind === "int") out.type = "integer";
    else if (c.kind === "min" && typeof c.value === "number") {
      if (c.inclusive === false) out.exclusiveMinimum = c.value;
      else out.minimum = c.value;
    } else if (c.kind === "max" && typeof c.value === "number") {
      if (c.inclusive === false) out.exclusiveMaximum = c.value;
      else out.maximum = c.value;
    }
  }
  return out;
}

function stringSchema(checks: readonly ZodCheck[]): JsonSchema {
  const out: JsonSchema = { type: "string" };
  for (const c of checks) {
    if (c.kind === "min" && typeof c.value === "number") out.minLength = c.value;
    else if (c.kind === "max" && typeof c.value === "number") out.maxLength = c.value;
  }
  return out;
}

/** Whether a property may be left out of the object. */
function isOptional(type: ZodTypeAny): boolean {
  const def = type._def as { typeName?: string; innerType?: ZodTypeAny; schema?: ZodTypeAny };
  switch (def.typeName) {
    case "ZodOptional":
    case "ZodDefault":
      return true;
    case "ZodEffects":
      return def.schema ? isOptional(def.schema) : false;
    case "ZodNullable":
      return def.innerType ? isOptional(def.innerType) : false;
    default:
      return false;
  }
}

/** The JSON Schema of a zod 3 type. An unknown kind gives `{}` (any value). */
export function zodToJsonSchema(type: ZodTypeAny): JsonSchema {
  // `_def` is zod 3's public-enough internal shape; each branch reads only its own fields.
  const def = type._def as Record<string, unknown> & { typeName?: string };
  switch (def.typeName) {
    case "ZodObject": {
      const shape = (def.shape as () => Record<string, ZodTypeAny>)();
      const properties: Record<string, JsonSchema> = {};
      const required: string[] = [];
      for (const [key, value] of Object.entries(shape)) {
        properties[key] = zodToJsonSchema(value);
        if (!isOptional(value)) required.push(key);
      }
      return withDescription({ type: "object", properties, ...(required.length > 0 ? { required } : {}) }, type);
    }
    case "ZodString":
      return withDescription(stringSchema((def.checks as ZodCheck[] | undefined) ?? []), type);
    case "ZodNumber":
      return withDescription(numberSchema((def.checks as ZodCheck[] | undefined) ?? []), type);
    case "ZodBoolean":
      return withDescription({ type: "boolean" }, type);
    case "ZodEnum":
      return withDescription({ type: "string", enum: [...(def.values as string[])] }, type);
    case "ZodLiteral": {
      const value = def.value;
      const t = typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "string";
      return withDescription({ type: t, const: value }, type);
    }
    case "ZodArray": {
      const out: JsonSchema = { type: "array", items: zodToJsonSchema(def.type as ZodTypeAny) };
      const min = def.minLength as { value: number } | null;
      const max = def.maxLength as { value: number } | null;
      if (min) out.minItems = min.value;
      if (max) out.maxItems = max.value;
      return withDescription(out, type);
    }
    case "ZodOptional":
    case "ZodDefault":
      // The description may sit on the wrapper (`.optional().describe()`) or inside it.
      return withDescription(zodToJsonSchema(def.innerType as ZodTypeAny), type);
    case "ZodNullable":
      return withDescription({ anyOf: [zodToJsonSchema(def.innerType as ZodTypeAny), { type: "null" }] }, type);
    case "ZodEffects":
      return withDescription(zodToJsonSchema(def.schema as ZodTypeAny), type);
    case "ZodUnion":
    case "ZodDiscriminatedUnion": {
      const options = def.options as ZodTypeAny[] | Map<unknown, ZodTypeAny>;
      const list = Array.isArray(options) ? options : [...options.values()];
      return withDescription({ anyOf: list.map(zodToJsonSchema) }, type);
    }
    default:
      return withDescription({}, type);
  }
}
