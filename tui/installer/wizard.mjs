/*
 * SPDX-FileCopyrightText: Copyright (c) 2026 Alexey Sedoykin
 * SPDX-License-Identifier: MIT
 */

import path from "node:path";
import { realpath } from "node:fs/promises";
import { createRegistry } from "../../adapters/registry.mjs";
import {
  installerSourceRoot, preflightInstallation, validateInstallationSelections
} from "../../installer-lib.mjs";
import en from "../locales/en.json";
import ru from "../locales/ru.json";

export const messages = { en, ru };
export const steps = { language: 1, folder: 2, agent: 3, model: 3, manual: 3, effort: 3, search: 4, review: 5 };
const languages = { en: "English", ru: "Русский" };
const manual = Symbol("manual");
const defaults = { model: null, manual: "", effort: null };

export function initialState() {
  return {
    pages: ["language"], uiLocale: "en", language: "en",
    folder: process.cwd(), search: true, ...defaults
  };
}

export function choices(page, state, ui) {
  switch (page) {
    case "language": return Object.entries(languages);
    case "agent":
      return state.agents.map(({ id, available }) =>
        [id, `${id} — ${available ? ui.available : ui.missing}`]);
    case "model":
      return [
        [null, ui.settings],
        ...state.models.map(({ id, displayName, isDefault }) => {
          const label = displayName && displayName !== id ? `${displayName} (${id})` : id;
          return [id, isDefault ? `${label} — ${ui.default}` : label];
        }),
        [manual, ui.manual]
      ];
    case "effort": {
      const { defaultReasoningEffort, reasoningEfforts } = state.option;
      return [
        [null, defaultReasoningEffort ? `${ui.default} (${defaultReasoningEffort})` : ui.default],
        ...reasoningEfforts.map(value => [value, value])
      ];
    }
    case "search": return [[true, ui.allow], [false, ui.deny]];
    default: return [];
  }
}

function selections(state) {
  const model = state.model === manual ? state.manual.trim() : state.model;
  const agentConfig = model ? { model } : null;
  if (state.effort) agentConfig.reasoningEffort = state.effort;
  return {
    target: state.target, locale: state.uiLocale, agentId: state.agent,
    agentConfig, webSearch: state.search
  };
}

export async function nextPage(page, state, status, signal) {
  switch (page) {
    case "language":
      return { next: "folder", uiLocale: state.language };
    case "folder": {
      status("checking");
      const target = await preflightInstallation(path.resolve(state.folder));
      if (target === state.target) return { next: "agent", folder: target };
      status("detecting");
      const source = await realpath(installerSourceRoot());
      const registry = await createRegistry({ adaptersRoot: path.join(source, "adapters") });
      const agents = (await registry.detectAll()).filter(agent => agent.id !== "mock");
      return {
        next: "agent", target, folder: target, inPlace: target === source, registry, agents,
        agent: state.agent ?? agents.find(agent => agent.available)?.id ?? agents[0].id,
        ...defaults
      };
    }
    case "agent": {
      const adapter = state.registry.get(state.agent);
      const capabilities = await adapter.getCapabilities();
      if (!capabilities.modelSelection) return { next: "search", ...defaults };
      status("loading");
      let models = [];
      let diagnostic;
      try {
        models = await adapter.getModelOptions(state.target, signal) ?? [];
      } catch (error) {
        diagnostic = [error.code, error.message].filter(Boolean).join(" ");
      }
      const keep = state.model === manual || models.some(item => item.id === state.model);
      return { next: "model", models, capabilities, diagnostic, ...(keep ? {} : defaults) };
    }
    case "model": {
      if (state.model === manual) return { next: "manual", effort: null };
      const option = state.models.find(item => item.id === state.model);
      if (state.capabilities.reasoningEffort && option?.reasoningEfforts?.length) {
        const effort = option.reasoningEfforts.includes(state.effort) ? state.effort : null;
        return { next: "effort", option, effort };
      }
      return { next: "search", effort: null };
    }
    case "manual":
    case "effort":
      return { next: "search" };
    case "search": {
      status("validating");
      const result = selections(state);
      await validateInstallationSelections(result);
      return { next: "review", selections: result };
    }
  }
}

export function review(state, ui) {
  const { target, locale, agentId, agentConfig, webSearch } = state.selections;
  return [
    `${ui.project}: ${target}`,
    `${ui.locale}: ${languages[locale]}`,
    `${ui.agentLabel}: ${agentId}`,
    `${ui.modelLabel}: ${agentConfig?.model ?? ui.agentDefault}`,
    ...(agentConfig?.reasoningEffort ? [`${ui.effortLabel}: ${agentConfig.reasoningEffort}`] : []),
    `${ui.searchLabel}: ${webSearch ? ui.allowed : ui.disabled}`
  ];
}

export function choose(page, value) {
  if (page === "agent") return { agent: value, ...defaults };
  if (page === "model") return { model: value, effort: null };
  return { [page]: value };
}
