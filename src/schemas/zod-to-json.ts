import { type ZodType } from "zod";

// Convert Zod schema to JSON Schema for MCP tool registration.
// We use a lightweight approach that walks the Zod (v4) schema definition.

type Def = Record<string, unknown> & { type: string };

interface Internals {
  _zod: { def: Def };
  description?: string;
}

export function zodToJsonSchema(schema: ZodType): Record<string, unknown> {
  return convertZodType(schema);
}

function defOf(schema: ZodType): Def {
  return (schema as unknown as Internals)._zod.def;
}

function descriptionOf(schema: ZodType): string | undefined {
  return (schema as unknown as Internals).description;
}

function withDescription(schema: ZodType, result: Record<string, unknown>): Record<string, unknown> {
  const description = descriptionOf(schema);
  return description ? { ...result, description } : result;
}

function convertZodType(schema: ZodType): Record<string, unknown> {
  const result = convertByType(schema, defOf(schema));
  // Wrappers like .optional().describe(...) carry the description on the
  // wrapper, not the inner type - keep it, or tool callers never see it
  const description = descriptionOf(schema);
  if (description && result.description === undefined) {
    result.description = description;
  }
  return result;
}

function convertByType(schema: ZodType, def: Def): Record<string, unknown> {
  switch (def.type) {
    case "object":
      return convertObject(schema, def);
    case "string":
      return convertString(schema, def);
    case "number":
      return convertNumber(schema, def);
    case "boolean":
      return withDescription(schema, { type: "boolean" });
    case "enum":
      return withDescription(schema, {
        type: "string",
        enum: Object.values(def.entries as Record<string, string>),
      });
    case "literal": {
      const value = (def.values as unknown[])[0];
      return withDescription(schema, {
        type: typeof value === "number" ? "number" : "string",
        const: value,
      });
    }
    case "array":
      return withDescription(schema, {
        type: "array",
        items: convertZodType(def.element as ZodType),
      });
    case "optional":
    case "nullable":
    case "nonoptional":
    case "readonly":
    case "catch":
      return convertZodType(def.innerType as ZodType);
    case "default":
    case "prefault":
      return {
        ...convertZodType(def.innerType as ZodType),
        default: def.defaultValue,
      };
    case "record":
      return withDescription(schema, { type: "object", additionalProperties: true });
    case "union":
      return withDescription(schema, {
        anyOf: (def.options as ZodType[]).map(convertZodType),
      });
    case "pipe": {
      // .transform() is pipe(schema, transform); z.preprocess() is
      // pipe(transform, schema). Describe the side that is a real schema.
      const input = def.in as ZodType;
      return convertZodType(defOf(input).type === "transform" ? (def.out as ZodType) : input);
    }
    case "lazy":
      return convertZodType((def.getter as () => ZodType)());
    default:
      return { type: "string" };
  }
}

function convertObject(schema: ZodType, def: Def): Record<string, unknown> {
  const shape = def.shape as Record<string, ZodType>;

  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const [key, value] of Object.entries(shape)) {
    properties[key] = convertZodType(value);
    if (!isOptional(value)) {
      required.push(key);
    }
  }

  const result: Record<string, unknown> = {
    type: "object",
    properties,
  };

  if (required.length > 0) {
    result.required = required;
  }

  return withDescription(schema, result);
}

// Each check (min, max, int, email, ...) is its own schema-like object with
// a `_zod.def` describing it.
function checksOf(def: Def): Def[] {
  const checks = def.checks as Array<{ _zod: { def: Def } }> | undefined;
  return (checks ?? []).map((c) => c._zod.def);
}

function convertString(schema: ZodType, def: Def): Record<string, unknown> {
  const result: Record<string, unknown> = { type: "string" };
  for (const check of checksOf(def)) {
    if (check.check === "min_length") result.minLength = check.minimum;
    if (check.check === "max_length") result.maxLength = check.maximum;
    if (check.check === "string_format" && check.format === "email") result.format = "email";
  }
  return withDescription(schema, result);
}

function convertNumber(schema: ZodType, def: Def): Record<string, unknown> {
  const result: Record<string, unknown> = { type: "number" };
  for (const check of checksOf(def)) {
    if (check.check === "number_format" && (check.format === "safeint" || check.format === "int32")) {
      result.type = "integer";
    }
    // Same output as before the zod 4 move: .positive() still gives minimum 0
    if (check.check === "greater_than") result.minimum = check.value;
    if (check.check === "less_than") result.maximum = check.value;
  }
  return withDescription(schema, result);
}

function isOptional(schema: ZodType): boolean {
  const type = defOf(schema).type;
  return type === "optional" || type === "default" || type === "prefault";
}
