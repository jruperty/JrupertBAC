// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

// The route-level half of the owner's section restrictions: every page a sidebar row can open
// must belong to a guarded section, and the root route must actually wire the guard in.

import assert from "node:assert/strict";
import test from "node:test";

import { sectionForRoute } from "../src/app/section-route-guard.ts";
import { readSrcAsync } from "./helpers/kit.ts";

test("every sidebar section owns exactly its pages", () => {
  const owned: [pathname: string, section: string][] = [
    ["/projects", "projects"],
    ["/projects/42", "projects"],
    ["/library", "library"],
    ["/hub", "hub"],
    ["/hub/runs", "hub"],
    ["/images", "images"],
    ["/images/x/y", "images"],
    ["/video", "video"],
    ["/audio", "audio"],
    ["/studio", "train"],
    ["/studio/runs", "train"],
    ["/data-recipes", "recipes"],
    ["/data-recipes/r1", "recipes"],
    ["/export", "export"],
    ["/api-monitor", "api"],
    ["/api-monitor/traffic", "api"],
    ["/tasks", "tasks"],
    ["/translate", "translate"],
    ["/monitor", "monitor"],
    ["/characters", "characters"],
    ["/characters/c1/edit", "characters"],
    ["/characters/c1/settings", "characters"],
    ["/assistants", "assistants"],
  ];
  for (const [pathname, section] of owned) {
    assert.equal(sectionForRoute(pathname), section, pathname);
  }
});

test("pages no section owns never bounce", () => {
  for (const pathname of [
    "/",
    "/chat",
    "/settings",
    "/login",
    "/change-password",
    "/videos",
    "/studioish",
    "/apimonitor",
    "/task",
  ]) {
    assert.equal(sectionForRoute(pathname), null, pathname);
  }
});

test("the assistant editor under /characters belongs to Assistants", () => {
  assert.equal(sectionForRoute("/characters/new/edit", { assistant: true }), "assistants");
  assert.equal(sectionForRoute("/characters/new/edit", { assistant: "true" }), "assistants");
  assert.equal(sectionForRoute("/characters/new/edit"), "characters");
  assert.equal(sectionForRoute("/characters/new/edit", { assistant: false }), "characters");
  assert.equal(sectionForRoute("/assistants", { assistant: true }), "assistants");
});

test("every destination the sidebar navigates to is guarded", async () => {
  const sidebar = await readSrcAsync("components/app-sidebar.tsx");
  const targets = [...sidebar.matchAll(/navigateFromRow\(\{\s*to:\s*"(\/[^"]+)"/g)].map(
    (match) => match[1],
  );
  assert.ok(targets.length >= 15, `expected the sidebar's destinations, found ${targets.length}`);
  for (const to of targets) {
    // Chat is the bounce destination itself, never a guarded section.
    if (to === "/chat") continue;
    assert.notEqual(sectionForRoute(to), null, `${to} escapes the section guard`);
  }
});

test("the root route wires the section guard into beforeLoad", async () => {
  const root = await readSrcAsync("app/routes/__root.tsx");
  assert.match(root, /sectionForRoute\(/, "beforeLoad no longer resolves sections");
  assert.match(root, /fetchDisabledSections\(\)/, "beforeLoad no longer reads the flags");
  assert.match(root, /rememberBlockedSection\(/, "the bounce no longer carries its reason");
});