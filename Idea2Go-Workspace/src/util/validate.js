/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

// Dependency-free JSON Schema validator covering the subset used by the SDD schemas
// (type, const, enum, pattern, minLength, minimum, required, properties, additionalProperties,
// items, minItems, uniqueItems, $ref to local pointers). Swap in ajv if you already ship it.

function resolveRef(root, ref) {
  if (!ref.startsWith('#/')) throw new Error('Only local $ref supported: ' + ref);
  return ref.slice(2).split('/').reduce((o, k) => (o == null ? o : o[k.replace(/~1/g, '/').replace(/~0/g, '~')]), root);
}

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function validate(schema, data, root = schema, path = '$', errors = []) {
  if (schema.$ref) return validate(resolveRef(root, schema.$ref), data, root, path, errors);
  const t = typeOf(data);
  if (schema.type) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = allowed.some((a) => a === t || (a === 'number' && t === 'integer'));
    if (!ok) { errors.push({ path, message: `expected ${allowed.join('|')}, got ${t}` }); return errors; }
  }
  if ('const' in schema && data !== schema.const) errors.push({ path, message: `must equal ${JSON.stringify(schema.const)}` });
  if (schema.enum && !schema.enum.includes(data)) errors.push({ path, message: `must be one of ${schema.enum.join(', ')}` });
  if (t === 'string') {
    if (schema.minLength != null && data.length < schema.minLength) errors.push({ path, message: 'must not be empty' });
    if (schema.pattern && !new RegExp(schema.pattern).test(data)) errors.push({ path, message: `does not match ${schema.pattern}` });
  }
  if (t === 'integer' || t === 'number') {
    if (schema.minimum != null && data < schema.minimum) errors.push({ path, message: `must be ≥ ${schema.minimum}` });
  }
  if (t === 'array') {
    if (schema.minItems != null && data.length < schema.minItems) errors.push({ path, message: `needs at least ${schema.minItems} item(s)` });
    if (schema.uniqueItems && new Set(data.map((x) => JSON.stringify(x))).size !== data.length) errors.push({ path, message: 'items must be unique' });
    if (schema.items) data.forEach((v, i) => validate(schema.items, v, root, `${path}[${i}]`, errors));
  }
  if (t === 'object') {
    for (const k of schema.required || []) if (!(k in data)) errors.push({ path: `${path}.${k}`, message: 'is required' });
    for (const [k, v] of Object.entries(data)) {
      const sub = schema.properties && schema.properties[k];
      if (sub) validate(sub, v, root, `${path}.${k}`, errors);
      else if (schema.additionalProperties === false) errors.push({ path: `${path}.${k}`, message: 'unexpected property' });
    }
  }
  return errors;
}

module.exports = { validate };
