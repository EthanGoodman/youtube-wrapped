/* How to get each app's data, step by step, for the Add an app page. Checked against each service's own help
   pages in November 2026 (see reports/Public data intake by platform.md). Apps without a guide here fall back to
   the steps their connector lists. */

export interface Guide {
  /** where to start: the service's own page */
  link?: { href: string; label: string };
  steps: string[];
  /** the file to drop here */
  file?: string;
  /** several files can be added together (e.g. one viewing history per account) */
  multiple?: boolean;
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
export const REQUEST_ONLY = new Set<string>([]);   // none right now: every app has a way in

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
    file: "the .zip, or one or more viewing history .csv files",
    multiple: true,
  },
  prime_video: {
    link: { href: "https://www.amazon.com/hz/privacy-central/data-requests/preview.html", label: "Request your Amazon data" },
    steps: [
      "Choose Prime Video and submit the request.",
      "Confirm the email Amazon sends.",
      "Download the .zip from Amazon's secure link.",
      "Drop the .zip here.",
    ],
    file: "the Amazon .zip",
    notes: ["Amazon's file covers everyone on the account; once it's read, you pick which devices and titles are yours."],
  },
  spotify: {
    link: { href: "https://www.spotify.com/account/privacy/", label: "Open Spotify privacy settings" },
    steps: [
      "Under Download your data, tick Extended streaming history.",
      "Press Request data and confirm the email Spotify sends.",
      "Download the .zip from Spotify's next email.",
    ],
    file: "the my_spotify_data .zip, or the .json files in it",
    multiple: true,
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
  // no usable official download: an unofficial sign-in, in plain steps
  epic: {
    link: { href: "https://www.epicgames.com/id/api/redirect?clientId=34a02cf8f4414e29b15921876da36f9a&responseType=code", label: "Get your Epic sign-in code" },
    steps: [
      "Sign in to epicgames.com first if it asks.",
      "The page shows a short block of text. Copy the authorizationCode value (the letters and numbers in quotes).",
      "Paste it on the right and press Fetch history within a few minutes. The code works once.",
    ],
    notes: ["Unofficial sign-in: there's no download with play history, so this reads it with your own sign-in. Remove it anytime."],
  },
  playstation: {
    link: { href: "https://ca.account.sony.com/api/v1/ssocookie", label: "Get your PlayStation sign-in code" },
    steps: [
      "Sign in at playstation.com first, then open the link above.",
      "Copy the npsso value (the long code in quotes).",
      "Paste it on the right and press Fetch history.",
    ],
    notes: ["Unofficial sign-in: there's no download with play history, so this reads it with your own sign-in. Remove it anytime. Treat the code like a password."],
  },
  crunchyroll: {
    link: { href: "https://www.crunchyroll.com", label: "Open Crunchyroll" },
    steps: [
      "Log in on the profile you watch with.",
      "Press F12, open Application → Cookies → crunchyroll.com, and copy the value of etp_rt.",
      "Paste it on the right and press Fetch history.",
    ],
    notes: ["Unofficial sign-in: there's no download with play history, so this reads it with your own sign-in. Remove it anytime. Treat the cookie like a password."],
  },
  steam: {
    steps: [
      "Press Sign in through Steam and sign in on Steam's own page.",
      "In Steam: Profile → Edit Profile → Privacy, set Game details to Public.",
      "Press Fetch history.",
    ],
    notes: ["With Game details private, Steam returns no games at all."],
  },
};
