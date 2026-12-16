/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { Idea2GoError } from "../errors.mjs";

function matchesType(value, type) {
  switch (type) {
    case "array":
      return Array.isArray(value);
    case "integer":
      return Number.isInteger(value);
    case "null":
      return value === null;
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    default:
      return typeof value === type;
  }
}

function resolveReference(rootSchema, reference) {
  if (!reference.startsWith("#/")) {
    throw new Error(`Unsupported schema reference: ${reference}`);
  }

  return reference
    .slice(2)
    .split("/")
    .map(part => part.replaceAll("~1", "/").replaceAll("~0", "~"))
    .reduce((value, key) => value?.[key], rootSchema);
}

export function collectSchemaErrors(value, schema, rootSchema = schema, path = "$") {
  if (schema.$ref) {
    const referenced = resolveReference(rootSchema, schema.$ref);
    return referenced
      ? collectSchemaErrors(value, referenced, rootSchema, path)
      : [`${path}: unresolved schema reference ${schema.$ref}`];
  }

  const errors = [];
  const types = schema.type === undefined
    ? null
    : Array.isArray(schema.type) ? schema.type : [schema.type];

  if (types && !types.some(type => matchesType(value, type))) {
    return [`${path}: expected ${types.join(" or ")}`];
  }

  if (Object.hasOwn(schema, "const") && !Object.is(value, schema.const)) {
    errors.push(`${path}: expected constant ${JSON.stringify(schema.const)}`);
  }

  if (schema.enum && !schema.enum.some(item => Object.is(item, value))) {
    errors.push(`${path}: expected one of ${schema.enum.map(JSON.stringify).join(", ")}`);
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${path}: must contain at least ${schema.minLength} character(s)`);
    }

    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) {
      errors.push(`${path}: does not match ${schema.pattern}`);
    }
  }

  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum) {
    errors.push(`${path}: must be at least ${schema.minimum}`);
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${path}: must contain at least ${schema.minItems} item(s)`);
    }

    if (schema.uniqueItems) {
      const serialized = value.map(item => JSON.stringify(item));
      if (new Set(serialized).size !== serialized.length) {
        errors.push(`${path}: items must be unique`);
      }
    }

    if (schema.items) {
      value.forEach((item, index) => {
        errors.push(...collectSchemaErrors(item, schema.items, rootSchema, `${path}[${index}]`));
      });
    }
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const required of schema.required ?? []) {
      if (!Object.hasOwn(value, required)) {
        errors.push(`${path}: missing required property ${required}`);
      }
    }

    for (const [key, child] of Object.entries(value)) {
      if (schema.properties?.[key]) {
        errors.push(
          ...collectSchemaErrors(child, schema.properties[key], rootSchema, `${path}.${key}`)
        );
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}: unknown property ${key}`);
      }
    }
  }

  return errors;
}

export function assertSchema(value, schema, code = "IDEA2GO-VALIDATION-001") {
  const errors = collectSchemaErrors(value, schema);

  if (errors.length > 0) {
    throw new Idea2GoError(code, errors.join("\n"));
  }
}
