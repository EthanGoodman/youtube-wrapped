/** The apps the stats engine computes in the browser, by id (every id in BROWSER_APPS has one). */
import { BROWSER_APPS } from "../../../../shared/src/browser-apps";
import { netflix } from "./netflix";
import { prime_video } from "./prime_video";
import { spotify } from "./spotify";
import { steam } from "./steam";
import type { EngineApp } from "./types";
import { youtube } from "./youtube";

export const ENGINE_APPS: Record<string, EngineApp> = { youtube, netflix, prime_video, spotify, steam };

for (const id of BROWSER_APPS) if (!ENGINE_APPS[id]) throw new Error(`No engine for ${id}`);
