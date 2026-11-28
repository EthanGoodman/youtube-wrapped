/* How to get each app's data, step by step, for the Add an app page. Checked against each service's own help
   pages in November 2026 (see reports/Public data intake by platform.md). Apps without a guide here fall back to
   the steps their connector lists. */

export interface Guide {
  /** where to start: the service's own page */
  link?: { href: string; label: string };
  steps: string[];
  /** the file to drop here */
  file?: string;
  /** one or two things that commonly go wrong (never how long things take) */
  notes?: string[];
  /** the service's official "request your data" page, for apps read another way for now */
  request?: { href: string; label: string };
}

export const SHELF_GROUP: Record<string, string> = {
  youtube: "Watch", netflix: "Watch", prime_video: "Watch", crunchyroll: "Watch",
  spotify: "Listen",
  steam: "Play", epic: "Play", playstation: "Play",
  instagram: "Social", tiktok: "Social",
};
export const GROUPS = ["Watch", "Listen", "Play", "Social"] as const;

/** Apps whose official route is a data request the shelf can't read yet: their cards show only that request. */
export const REQUEST_ONLY = new Set(["playstation", "epic"]);

export const GUIDES: Record<string, Guide> = {
  youtube: {
    link: { href: "https://takeout.google.com", label: "Open Google Takeout" },
    steps: [
      "Press Deselect all, then tick only YouTube and YouTube Music.",
      "Under Multiple formats, set History to JSON.",
      "Under All YouTube data included, keep only history.",
      "Create the export, then download the .zip from Google's email.",
    ],
    file: "the Takeout .zip, or watch-history.json",
    notes: ["History must be JSON. The HTML default can't be read."],
  },
  netflix: {
    link: { href: "https://www.netflix.com/account/getmyinfo", label: "Request your Netflix data" },
    steps: [
      "Request your personal information and confirm the email Netflix sends.",
      "Download the .zip from the link in Netflix's next email.",
      "Drop it here. If there's more than one profile, pick yours.",
    ],
    file: "the .zip, or ViewingActivity.csv",
  },
  prime_video: {
    link: { href: "https://www.amazon.com/hz/privacy-central/data-requests/preview.html", label: "Request your Amazon data" },
    steps: [
      "Choose Prime Video and submit the request.",
      "Confirm the email Amazon sends.",
      "Download the .zip from Amazon's secure link.",
      "Drop it here with your profile's watch history (see the README).",
    ],
    file: "the Amazon .zip and your profile's watch history",
  },
  spotify: {
    link: { href: "https://www.spotify.com/account/privacy/", label: "Open Spotify privacy settings" },
    steps: [
      "Under Download your data, tick Extended streaming history.",
      "Press Request data and confirm the email Spotify sends.",
      "Download the .zip from Spotify's next email.",
    ],
    file: "the my_spotify_data .zip",
    notes: ["Tick Extended streaming history: account data alone covers only the past year."],
  },
  instagram: {
    link: { href: "https://accountscenter.instagram.com/info_and_permissions/dyi/", label: "Open Accounts Center" },
    steps: [
      "Export your information → Create export → Export to device.",
      "Set Format to JSON and Date range to All time.",
      "Download it from the same page when it's ready.",
    ],
    file: "the instagram .zip",
  },
  tiktok: {
    link: { href: "https://www.tiktok.com/support/faq_detail?id=7543597460594285112", label: "TikTok's download guide" },
    steps: [
      "In TikTok: Settings and privacy → Account → Download your data.",
      "Choose JSON and All data, then Request data.",
      "Download it from the Download data tab.",
    ],
  },
  // official requests whose files the shelf can't read yet (see REQUEST_ONLY)
  playstation: {
    link: { href: "https://www.playstation.com/en-us/support/account/data-request/", label: "How Sony's data request works" },
    steps: [
      "Sign in to Account Management on playstation.com.",
      "Open Privacy Settings → Data Access Requests → Request Data, and press OK.",
      "Sony emails you to confirm, then again when it's ready.",
      "Open the second email's link and sign in. An Excel file downloads.",
    ],
  },
  epic: {
    link: { href: "https://www.epicgames.com/account/personal", label: "Open your Epic account" },
    steps: [
      "Scroll to Download account information and press Request Download.",
      "Epic emails you when it's ready. Follow the link and sign in.",
      "Press Download file, then enter the code or password Epic emails you.",
    ],
  },
  steam: {
    link: { href: "https://steamcommunity.com/dev/apikey", label: "Get a Steam Web API key" },
    steps: [
      "Get a free Web API key (any domain name works, e.g. localhost) and paste it below.",
      "Paste your profile link below (steamcommunity.com/id/… or /profiles/…).",
      "In Steam: Profile → Edit Profile → Privacy, set Game details to Public.",
    ],
    notes: ["With Game details private, Steam returns no games at all."],
  },
};
