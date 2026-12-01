/** Where each game platform's art and store pages are when its catalog doesn't name them (Python ingest _links). */
import type { Links } from "./build";

// Steam moved its art from shared.cloudflare.steamstatic.com (now a redirect, which the image relay never follows)
const STEAM_ART = "https://shared.steamstatic.com/store_item_assets/steam/apps/";

export const GAME_LINKS: Record<"steam" | "epic" | "playstation", Links> = {
  steam: (appid) => [`${STEAM_ART}${appid}/library_600x900.jpg`, `${STEAM_ART}${appid}/header.jpg`, `https://store.steampowered.com/app/${appid}/`],
  // Epic and PlayStation name their art per game (saved in the catalog)
  epic: () => [null, null, null],
  playstation: () => [null, null, null],
};
