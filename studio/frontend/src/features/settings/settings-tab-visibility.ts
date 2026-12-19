// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import type { SettingsTab } from "./stores/settings-dialog-store";

// Tabs whose every route is owner-only (installation-wide settings), so managed accounts would only
// see 403s; Sandbox is excluded: only OS sections are owner-only (SandboxTab skips them).
// Import/Export reads the installation's own conversations and imports, so it joins them.
export const OWNER_ONLY_SETTINGS_TABS: ReadonlySet<SettingsTab> = new Set<SettingsTab>([
  "accounts",
  "resources",
  "remote-lan",
  "agents",
  "computer-use",
  "debugging",
  "import-export",
]);

// Tabs that mirror a hideable sidebar/profile section: when the owner turns the section off for a
// managed account, the tab goes too. Keyed by the account's disabled-sections id.
export const SECTION_GATED_SETTINGS_TABS: ReadonlyMap<SettingsTab, string> =
  new Map<SettingsTab, string>([["api-keys", "api"]]);

export function settingsTabVisible(
  tab: SettingsTab,
  isOwner: boolean,
  disabledSections?: readonly string[],
): boolean {
  if (isOwner) return true;
  if (OWNER_ONLY_SETTINGS_TABS.has(tab)) return false;
  const gatedSection = SECTION_GATED_SETTINGS_TABS.get(tab);
  return gatedSection === undefined || !disabledSections?.includes(gatedSection);
}

export function resolveSettingsTab(
  requested: SettingsTab,
  isOwner: boolean,
  disabledSections?: readonly string[],
): SettingsTab {
  return settingsTabVisible(requested, isOwner, disabledSections) ? requested : "general";
}
