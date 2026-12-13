/**
 * Build a registry from Gemini function declarations.
 * The declaration remains the source of truth for the model-facing schema.
 */
export function createToolRegistry(toolGroups = []) {
  const registry = new Map();

  for (const group of toolGroups) {
    for (const declaration of group.functionDeclarations || []) {
      if (!declaration?.name || !declaration.parametersJsonSchema) {
        throw new Error("Every tool must have a name and parametersJsonSchema.");
      }
      if (registry.has(declaration.name)) {
        throw new Error(`Duplicate tool declaration: ${declaration.name}`);
      }

      registry.set(declaration.name, {
        name: declaration.name,
        description: declaration.description || "",
        schema: declaration.parametersJsonSchema,
      });
    }
  }

  return registry;
}

export function validateToolArguments(schema, value, path = "arguments") {
  if (!schema || typeof schema !== "object") {
    throw new Error(`Invalid schema for ${path}.`);
  }

  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`${path} must be an object.`);
    }

    for (const key of schema.required || []) {
      if (!(key in value)) throw new Error(`${path}.${key} is required.`);
    }

    for (const [key, childSchema] of Object.entries(schema.properties || {})) {
      if (key in value) validateToolArguments(childSchema, value[key], `${path}.${key}`);
    }

    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(schema.properties || {}));
      for (const key of Object.keys(value)) {
        if (!allowed.has(key)) throw new Error(`${path}.${key} is not allowed.`);
      }
    }
    return true;
  }

  if (schema.type === "array") {
    if (!Array.isArray(value)) throw new Error(`${path} must be an array.`);
    if (schema.minItems != null && value.length < schema.minItems) {
      throw new Error(`${path} must contain at least ${schema.minItems} items.`);
    }
    if (schema.maxItems != null && value.length > schema.maxItems) {
      throw new Error(`${path} must contain at most ${schema.maxItems} items.`);
    }
    if (schema.items) {
      value.forEach((item, index) =>
        validateToolArguments(schema.items, item, `${path}[${index}]`)
      );
    }
    return true;
  }

  const actualType = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  const typeMatches =
    schema.type === "integer" ? Number.isInteger(value) :
    schema.type === "number" ? typeof value === "number" && Number.isFinite(value) :
    schema.type === "string" ? typeof value === "string" :
    schema.type === "boolean" ? typeof value === "boolean" :
    schema.type === "null" ? value === null :
    schema.type === actualType;

  if (!typeMatches) throw new Error(`${path} must be ${schema.type}.`);
  if (schema.enum && !schema.enum.includes(value)) {
    throw new Error(`${path} must be one of: ${schema.enum.join(", ")}.`);
  }
  if (typeof value === "string") {
    if (schema.minLength != null && value.length < schema.minLength) {
      throw new Error(`${path} is too short.`);
    }
    if (schema.maxLength != null && value.length > schema.maxLength) {
      throw new Error(`${path} is too long.`);
    }
    if (schema.pattern && !(new RegExp(schema.pattern).test(value))) {
      throw new Error(`${path} has an invalid format.`);
    }
  }
  if (typeof value === "number") {
    if (schema.minimum != null && value < schema.minimum) {
      throw new Error(`${path} must be at least ${schema.minimum}.`);
    }
    if (schema.maximum != null && value > schema.maximum) {
      throw new Error(`${path} must be at most ${schema.maximum}.`);
    }
  }
  return true;
}
