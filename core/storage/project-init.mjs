/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { open, readFile, rename } from "node:fs/promises";
import path from "node:path";

import { Idea2GoError } from "../errors.mjs";
import { resolveProjectPath, STATUS, TRACE } from "./project-root.mjs";

const CONFIG = ".agents/config.json";

/**
 * Creates the Idea2Go project state: .agents/STATUS.json, .agents/TRACE.json
 * and .agents/config.json, in that publication order (STATUS last). The
 * operation is create-only: an existing target aborts with no writes.
 *
 * STATUS and TRACE bytes come from the installed defaults, so a project
 * initialized by the CLI is byte-identical to one initialized by the
 * installer. The config carries no secrets.
 */
export async function initializeProjectState({
  projectRoot, pluginRoot, locale, webSearch, activeAgent, agents
}) {
  if (!["en", "ru"].includes(locale)) {
    throw new Idea2GoError("IDEA2GO-INSTALL-003", `Unsupported locale: ${locale}`);
  }
  if (typeof webSearch !== "boolean") {
    throw new Idea2GoError("IDEA2GO-INSTALL-003", "Web-search permission must be true or false.");
  }
  if (activeAgent !== undefined &&
      (typeof activeAgent !== "string" || !/^[a-z][a-z0-9-]*$/u.test(activeAgent))) {
    throw new Idea2GoError("IDEA2GO-INSTALL-003", `Invalid agent id: ${activeAgent}`);
  }
  if (agents !== undefined &&
      (typeof agents !== "object" || agents === null || Array.isArray(agents) ||
        Object.values(agents).some(section => typeof section !== "object" || section === null || Array.isArray(section)))) {
    throw new Idea2GoError("IDEA2GO-INSTALL-003", "Invalid agents configuration.");
  }

  const config = {
    locale,
    webSearch: { idea: webSearch, requirements: webSearch, tasks: webSearch },
    ...(activeAgent !== undefined ? { activeAgent } : {}),
    ...(agents !== undefined ? { agents } : {})
  };

  for (const relative of [STATUS, TRACE, CONFIG]) {
    const target = await resolveProjectPath(projectRoot, relative);
    const handle = await open(target, "r").catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (handle) {
      await handle.close();
      throw new Idea2GoError("IDEA2GO-INSTALL-001",
        `Idea2Go project state already exists: ${relative}. No files were modified.`);
    }
  }

  async function publish(relative, text) {
    const target = await resolveProjectPath(projectRoot, relative);
    const handle = await open(`${target}.tmp`, "wx", 0o600);
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(`${target}.tmp`, target);
    const directory = await open(path.dirname(target), "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }

  await publish(TRACE, await readFile(path.join(pluginRoot, "defaults", "TRACE.json"), "utf8"));
  await publish(CONFIG, `${JSON.stringify(config, null, 2)}\n`);
  await publish(STATUS, await readFile(path.join(pluginRoot, "defaults", "STATUS.json"), "utf8"));
  return { config };
}
