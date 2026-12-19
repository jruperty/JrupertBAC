// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026-present the Unsloth AI Inc. team. All rights reserved. See /studio/LICENSE.AGPL-3.0

import { useEffect, useState } from "react";
import { apiUrl } from "@/lib/api-base";
import { useIsAccountOwner } from "./account-session";
import { AUTH_SESSION_CLEARED_EVENT, AUTH_SESSION_STORED_EVENT, getAuthToken } from "./session";

/** The owner-set capability flags for the signed-in account. Display policy only: the server
 *  enforces the same flags on every gated route. An unknown read stays allowed, so a slow or
 *  failed read never hides a control the server would accept; the next load settles it. */
export type AccountCapabilities = { canLoadModels: boolean; sandboxEnabled: boolean };

const ALLOWED: AccountCapabilities = { canLoadModels: true, sandboxEnabled: true };

let cache: { token: string | null; caps: AccountCapabilities } = { token: null, caps: ALLOWED };
let inflight: Promise<void> | null = null;

function refresh(): Promise<void> {
  const token = getAuthToken();
  if (!token) {
    cache = { token: null, caps: ALLOWED };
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
          caps: {
            canLoadModels: data.can_load_models !== false,
            sandboxEnabled: data.sandbox_enabled !== false,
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
    return () => {
      window.removeEventListener(AUTH_SESSION_STORED_EVENT, sync);
      window.removeEventListener(AUTH_SESSION_CLEARED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  if (isOwner) return ALLOWED;
  return caps;
}