/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

export class Idea2GoError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = "Idea2GoError";
    this.code = code;
  }
}

export function formatError(error) {
  if (error instanceof Idea2GoError) {
    return `${error.code}\n\n${error.message}`;
  }

  return `IDEA2GO-INTERNAL-001\n\n${error instanceof Error ? error.message : String(error)}`;
}

export function formatMessage(messages, key, values = {}) {
  const template = messages[key] ?? key;

  return Object.entries(values).reduce(
    (message, [name, value]) => message.replaceAll(`{${name}}`, String(value)),
    template
  );
}
