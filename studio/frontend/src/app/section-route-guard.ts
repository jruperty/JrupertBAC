// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

// Route-level enforcement of the owner's per-account sidebar restrictions. The sidebar grays a
// disabled entry and its click guard stops the menu; this stops the page itself, so a typed or
// linked URL for a disabled section bounces to chat like every other gated route. Pure module:
// no imports, so the route mapping is testable under node's type stripping.

/** Each sidebar section and the route prefix it owns, mirroring the nav rows in app-sidebar.tsx.
 *  The backend owns /api itself, so the API section's page is /api-monitor (see routes/api.tsx). */
const SECTION_ROUTES: ReadonlyArray<readonly [prefix: string, section: string]> = [
  ["/projects", "projects"],
  ["/library", "library"],
  ["/hub", "hub"],
  ["/images", "images"],
  ["/studio", "train"],
  ["/video", "video"],
  ["/audio", "audio"],
  ["/data-recipes", "recipes"],
  ["/export", "export"],
  ["/api-monitor", "api"],
  ["/tasks", "tasks"],
  ["/translate", "translate"],
  ["/monitor", "monitor"],
  ["/characters", "characters"],
  ["/assistants", "assistants"],
];

/** The section a pathname belongs to, or null for pages no section owns (chat, settings, login).
 *  `search` stays opaque here: the lifted-guard tests eval the call site as plain JavaScript, so
 *  the narrowing cast lives in this module rather than at the call site. */
export function sectionForRoute(pathname: string, search?: unknown): string | null {
  let section: string | null = null;
  for (const [prefix, id] of SECTION_ROUTES) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
      section = id;
      break;
    }
  }
  // The Assistants "new" flow edits through the characters editor with ?assistant=true, so that
  // URL belongs to Assistants even while it sits under the /characters prefix. The route accepts
  // the flag as a boolean or the raw query string, so the guard accepts both.
  const assistant = (search as { readonly assistant?: unknown } | undefined)?.assistant;
  if (section === "characters" && (assistant === true || assistant === "true")) {
    return "assistants";
  }
  return section;
}

// The bounce reason rides in sessionStorage so the landing page can explain it: a toast fired
// inside beforeLoad would race the toaster's mount on a cold direct-URL load. The timestamp lets
// a marker from a bounce that never rendered (same-page redirect) expire instead of firing late.
const BLOCKED_SECTION_KEY = "unslo…tion";
const BLOCKED_SECTION_TTL_MS = 10_000;

export function rememberBlockedSection(section: string): void {
  try {
    sessionStorage.setItem(BLOCKED_SECTION_KEY, `${Date.now()} ${section}`);
  } catch {
    // A storage-less context loses the explanation, never the block.
  }
}

export function takeBlockedSection(): string | null {
  try {
    const stored = sessionStorage.getItem(BLOCKED_SECTION_KEY);
    if (stored === null) return null;
    sessionStorage.removeItem(BLOCKED_SECTION_KEY);
    const space = stored.indexOf(" ");
    const stamp = Number(stored.slice(0, space));
    const section = stored.slice(space + 1);
    if (!section || !Number.isFinite(stamp) || Date.now() - stamp > BLOCKED_SECTION_TTL_MS) {
      return null;
    }
    return section;
  } catch {
    return null;
  }
}