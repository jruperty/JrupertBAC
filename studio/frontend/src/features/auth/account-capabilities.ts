// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import { useEffect, useState } from "react";
import { apiUrl } from "@/lib/api-base";
import { useIsAccountOwner } from "./account-session";
import { AUTH_SESSION_CLEARED_EVENT, AUTH_SESSION_STORED_EVENT, getAuthToken } from "./session";

/** The owner-set capability flags for the signed-in account. Display policy only: the server
 *  enforces the same flags on every gated route. An unknown read stays allowed, so a slow or
 *  failed read never hides a control the server would accept; the next load settles it.
 *  Polls so an owner's change shows up on the basic user's side without a refresh. */
export type AccountCapabilities = {
  canLoadModels: boolean;
  sandboxEnabled: boolean;
  webSearchEnabled: boolean;
  codeToolsEnabled: boolean;
  fileUploadsEnabled: boolean;
  disabledSections: string[];
};

const ALLOWED: AccountCapabilities = {
  canLoadModels: true,
  sandboxEnabled: true,
  webSearchEnabled: true,
  codeToolsEnabled: true,
  fileUploadsEnabled: true,
  disabledSections: [],
};

/** Owner edits land here within one interval; focus/visibility refetches close the gap. */
const REFRESH_INTERVAL_MS = 20_000;

let cache: { token: string | null; caps: AccountCapabilities; updatedAt: number } = {
  token: null,
  caps: ALLOWED,
  updatedAt: 0,
};
let inflight: Promise<void> | null = null;

function refresh(): Promise<void> {
  const token = getAuthToken();
  if (!token) {
    cache = { token: null, caps: ALLOWED, updatedAt: 0 };
    return Promise.resolve();
  }
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const response = await fetch(apiUrl("/api/auth/account"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) {
        const data = await response.json();
        cache = {
          token,
          updatedAt: Date.now(),
          caps: {
            canLoadModels: data.can_load_models !== false,
            sandboxEnabled: data.sandbox_enabled !== false,
            webSearchEnabled: data.web_search_enabled !== false,
            codeToolsEnabled: data.code_tools_enabled !== false,
            fileUploadsEnabled: data.file_uploads_enabled !== false,
            disabledSections: Array.isArray(data.disabled_sections)
              ? data.disabled_sections
              : [],
          },
        };
      }
    } catch {
      // Display policy: keep the last known answer.
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Route-guard read: the signed-in account's disabled sections. Reuses the poll cache while it
 *  is fresh so navigation adds no request; otherwise fetches once. An unknown read stays allowed,
 *  matching the display policy above — this is display policy too; the server enforces what it
 *  enforces. The owner's read comes back empty from the server, so the owner is never bounced. */
export async function fetchDisabledSections(): Promise<readonly string[]> {
  const token = getAuthToken();
  if (!token) return [];
  if (cache.token === token && Date.now() - cache.updatedAt < REFRESH_INTERVAL_MS) {
    return cache.caps.disabledSections;
  }
  await refresh();
  return cache.token === token ? cache.caps.disabledSections : [];
}

export function useAccountCapabilities(): AccountCapabilities {
  const isOwner = useIsAccountOwner();
  const [caps, setCaps] = useState<AccountCapabilities>(
    cache.token === getAuthToken() ? cache.caps : ALLOWED,
  );
  useEffect(() => {
    const sync = () => setCaps(cache.token === getAuthToken() ? cache.caps : ALLOWED);
    window.addEventListener(AUTH_SESSION_STORED_EVENT, sync);
    window.addEventListener(AUTH_SESSION_CLEARED_EVENT, sync);
    window.addEventListener("storage", sync);
    void refresh().then(sync);
    // Live updates: poll while mounted, and refetch when the tab regains focus/visibility.
    const timer = window.setInterval(() => {
      void refresh().then(sync);
    }, REFRESH_INTERVAL_MS);
    const refetchVisible = () => {
      if (document.visibilityState === "visible") void refresh().then(sync);
    };
    document.addEventListener("visibilitychange", refetchVisible);
    window.addEventListener("focus", refetchVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refetchVisible);
      window.removeEventListener("focus", refetchVisible);
      window.removeEventListener(AUTH_SESSION_STORED_EVENT, sync);
      window.removeEventListener(AUTH_SESSION_CLEARED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  if (isOwner) return ALLOWED;
  return caps;
}