/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  AgentError, assertCapabilities, assertManifest,
  CONTRACT_API_VERSION, isAgentId
} from "./contract.mjs";

// The methods every apiVersion-1 adapter must provide. Structural rather than
// instanceof: the caller may load this registry and the adapter entrypoint
// from two copies of the kit (source and installed), which breaks instanceof.
const REQUIRED_METHODS = Object.freeze([
  "detect", "getVersion", "getCapabilities", "validateConfig", "startSession",
  "sendMessage", "resumeSession", "cancel", "closeSession"
]);

/**
 * Loads the trusted adapters shipped with the Idea2Go distribution
 * (installed at <project>/.agents/idea2go/adapters). No executable code is
 * loaded from user-writable project locations: a directory qualifies as an
 * adapter only when it contains a manifest with apiVersion 1, the fixed
 * entrypoint name, and an id equal to the directory name.
 */
export async function createRegistry({ adaptersRoot, config = {} }) {
  const agents = (config && typeof config === "object" && !Array.isArray(config.agents)) ? config.agents : {};
  const adapters = new Map();
  const order = [];

  let entries;
  try {
    entries = await readdir(adaptersRoot, { withFileTypes: true });
  } catch (error) {
    throw new AgentError("IDEA2GO-AGENT-001", `Cannot read the adapter registry: ${adaptersRoot}: ${error.message}`);
  }

  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!entry.isDirectory() || !isAgentId(entry.name)) continue;
    const directory = path.join(adaptersRoot, entry.name);
    const manifestPath = path.join(directory, "manifest.json");

    let manifest;
    try {
      manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    } catch (error) {
      throw new AgentError("IDEA2GO-AGENT-001", `Invalid adapter manifest: ${manifestPath}: ${error.message}`);
    }
    await assertManifest(manifest);

    if (manifest.apiVersion !== CONTRACT_API_VERSION) {
      throw new AgentError(
        "IDEA2GO-AGENT-001",
        `Adapter ${manifest.id} uses contract apiVersion ${manifest.apiVersion}; this Idea2Go requires ${CONTRACT_API_VERSION}.`
      );
    }
    if (manifest.id !== entry.name) {
      throw new AgentError("IDEA2GO-AGENT-001", `Adapter directory ${entry.name} declares id ${manifest.id}.`);
    }
    if (adapters.has(manifest.id)) {
      throw new AgentError("IDEA2GO-AGENT-001", `Duplicate adapter id: ${manifest.id}`);
    }

    const entrypoint = path.join(directory, manifest.entrypoint);
    const module = await import(pathToFileURL(entrypoint).href);
    const Adapter = module.default;
    if (typeof Adapter !== "function") {
      throw new AgentError("IDEA2GO-AGENT-001", `Adapter ${manifest.id} does not export an adapter class.`);
    }
    const agentConfig = (agents && typeof agents === "object" && !Array.isArray(agents) &&
      agents[manifest.id] && typeof agents[manifest.id] === "object" && !Array.isArray(agents[manifest.id]))
      ? agents[manifest.id]
      : {};
    const adapter = new Adapter({ manifest, config: agentConfig });
    const missing = REQUIRED_METHODS.filter(method => typeof adapter[method] !== "function");
    if (missing.length) {
      throw new AgentError("IDEA2GO-AGENT-001",
        `Adapter ${manifest.id} does not implement the agent contract (missing: ${missing.join(", ")}).`);
    }
    await assertCapabilities(await adapter.getCapabilities());

    adapters.set(manifest.id, adapter);
    order.push(manifest.id);
  }

  return {
    ids() {
      return [...order];
    },
    has(id) {
      return adapters.has(id);
    },
    get(id) {
      const adapter = adapters.get(id);
      if (!adapter) {
        throw new AgentError("IDEA2GO-AGENT-001",
          `Unknown agent: ${id}. Installed adapters: ${order.join(", ") || "none"}.`);
      }
      return adapter;
    },

    /** @returns {Promise<Array<{id, name, manifest, adapter}>>} */
    entries() {
      return order.map(id => {
        const adapter = adapters.get(id);
        return { id, name: adapter.manifest.name, manifest: adapter.manifest, adapter };
      });
    },

    /** Detects every adapter; used by agents detect, doctor and the installer. */
    async detectAll() {
      const results = [];
      for (const { id, name, adapter } of this.entries()) {
        try {
          const detection = await adapter.detect();
          results.push({
            id, name,
            available: detection.available === true,
            executable: detection.executable ?? null,
            version: detection.version ?? null,
            capabilities: await adapter.getCapabilities()
          });
        } catch (error) {
          results.push({ id, name, available: false, executable: null, version: null, error: error.message });
        }
      }
      return results;
    }
  };
}
