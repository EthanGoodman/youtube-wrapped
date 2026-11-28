/* How to get each app's data, step by step, for the Add an app page. Checked against each service's own help
   pages in November 2026 (see reports/Public data intake by platform.md). Apps without a guide here fall back to
   the steps their connector lists. */

export interface Guide {
  /** where to start: the service's own page */
  link?: { href: string; label: string };
  steps: string[];
  /** what to pick on the way, shown as chips */
  pick?: string[];
  /** the file to drop here */
  file?: string;
  /** how long the data takes to arrive, as a tag */
  wait?: string;
  /** what commonly goes wrong */
  heads?: string[];
}

export const SHELF_GROUP: Record<string, string> = {
  youtube: "Watch", netflix: "Watch", prime_video: "Watch", crunchyroll: "Watch",
  spotify: "Listen",
  steam: "Play", epic: "Play", playstation: "Play",
  instagram: "Social", tiktok: "Social",
};
export const GROUPS = ["Watch", "Listen", "Play", "Social"] as const;

export const GUIDES: Record<string, Guide> = {
  youtube: {
    wait: "Minutes to days",
    link: { href: "https://takeout.google.com", label: "Open Google Takeout" },
    steps: [
      "Press Deselect all, then tick only YouTube and YouTube Music.",
      "Under Multiple formats, set History to JSON.",
      "Under All YouTube data included, keep only history.",
      "Next step: export once, as a .zip, then Create export.",
      "Google emails you a link. Download the .zip and drop it here.",
    ],
    pick: ["History: JSON", "Export once", ".zip"],
    file: "the Takeout .zip, or watch-history.json",
    heads: [
      "HTML is the default. Switch History to JSON or the file can't be read.",
      "Videos watched while your history was paused were never saved, so they can't show up.",
      "The download link lasts about 7 days and works 5 times.",
    ],
  },
  netflix: {
    wait: "Up to 30 days",
    link: { href: "https://www.netflix.com/account/getmyinfo", label: "Request your Netflix data" },
    steps: [
      "Request your personal information and confirm the email Netflix sends.",
      "When it's ready, download the .zip from the link in the email.",
      "Drop it here. If it has more than one profile, pick yours.",
      "In a hurry? On Viewing activity, Download all gives each profile's titles and dates right away.",
    ],
    pick: ["Full export: times + durations", "Quick: dates only"],
    file: "the .zip (ViewingActivity.csv), or NetflixViewingHistory.csv",
    heads: [
      "The full export can take up to 30 days after you confirm.",
      "The quick download has dates only, so hours are estimated and there are no times of day.",
      "Profiles with their own email ask through privacy@netflix.com instead.",
    ],
  },
  prime_video: {
    wait: "Up to a month",
    link: { href: "https://www.amazon.com/hz/privacy-central/data-requests/preview.html", label: "Request your Amazon data" },
    steps: [
      "Choose Prime Video and submit the request.",
      "Confirm the email Amazon sends, or the request never starts.",
      "Download the .zip from the secure link when it arrives.",
      "Drop it here with your profile's watch history (see the README).",
    ],
    pick: ["Category: Prime Video"],
    file: "the Amazon .zip and your profile's watch history",
    heads: [
      "It can take up to a month.",
      "The export mixes every profile on the account, so your profile's watch history is needed to keep only yours.",
    ],
  },
  spotify: {
    wait: "Days to weeks",
    link: { href: "https://www.spotify.com/account/privacy/", label: "Open Spotify privacy settings" },
    steps: [
      "Under Download your data, tick Extended streaming history.",
      "Press Request data and confirm the email Spotify sends.",
      "When the next email arrives, download the .zip and drop it here.",
    ],
    pick: ["Extended streaming history"],
    file: "the my_spotify_data .zip",
    heads: [
      "Account data alone covers only the past year. Extended history goes back to day one.",
      "Spotify doesn't say how long it takes; it's often days to a few weeks.",
      "Check your spam folder for both emails.",
    ],
  },
  instagram: {
    wait: "Hours to days",
    link: { href: "https://accountscenter.instagram.com/info_and_permissions/dyi/", label: "Open Accounts Center" },
    steps: [
      "Export your information → Create export → Export to device.",
      "Set Format to JSON and Date range to All time.",
      "Start the export, then download it from the same page when it's ready.",
    ],
    pick: ["Format: JSON", "Date range: All time"],
    file: "the instagram .zip",
    heads: [
      "HTML exports can't be read. Choose JSON.",
      "The date range defaults to the last year. Pick All time.",
      "Messages are never read, only who you talk to and how often.",
    ],
  },
  tiktok: {
    wait: "A few days",
    link: { href: "https://www.tiktok.com/support/faq_detail?id=7543597460594285112", label: "TikTok's download guide" },
    steps: [
      "In TikTok: Settings and privacy → Account → Download your data.",
      "Choose JSON and All data, then Request data.",
      "Download it from the Download data tab when it's ready.",
    ],
    pick: ["Format: JSON", "All data"],
    heads: [
      "TXT leaves most of your activity out. Choose JSON.",
      "The download is only available for about 4 days.",
    ],
  },
  // the official ways to ask for your data (the shelf doesn't read these files yet: they're being requested to see what's in them)
  playstation: {
    wait: "Up to 7 days",
    link: { href: "https://www.playstation.com/en-us/support/account/data-request/", label: "How Sony's data request works" },
    steps: [
      "Sign in to Account Management on playstation.com.",
      "Open Privacy Settings, then Data Access Requests, then Request Data, and press OK.",
      "Sony emails your sign-in address twice: once to confirm, then again when it's ready.",
      "Open the second email's link and sign in. An Excel file downloads.",
    ],
    pick: ["Privacy Settings", "Data Access Requests", "Request Data"],
    file: "the Excel file Sony sends",
    heads: [
      "The download link works for 7 days after the second email.",
      "The shelf doesn't read this file yet.",
    ],
  },
  epic: {
    link: { href: "https://www.epicgames.com/account/personal", label: "Open your Epic account" },
    steps: [
      "Sign in, scroll to Download account information and press Request Download.",
      "Epic emails you when it's ready. Follow the link and sign in again.",
      "Under Download account information, press Download file.",
      "Enter the code or password Epic emails you, then save the PDF.",
    ],
    pick: ["Download account information", "Request Download"],
    file: "the PDF Epic sends",
    heads: [
      "The PDF is locked with the code or password from Epic's email.",
      "The shelf doesn't read this file yet.",
    ],
  },
  crunchyroll: {
    link: { href: "https://help.crunchyroll.com/hc/en-us/articles/34292052724884-Data-Privacy", label: "Crunchyroll's data privacy page" },
    steps: [
      "Open the form for where you live: US states, UK and EU (GDPR), or Brazil (LGPD).",
      "Ask for a copy of your personal data, including your watch history.",
      "Confirm the email Crunchyroll or Sony sends, or the request may not start.",
      "Save whatever file comes back.",
    ],
    heads: [
      "There's no download button: this is a privacy request, so it can take a while.",
      "Forms only cover some regions.",
      "The shelf doesn't read this file yet.",
    ],
  },
  steam: {
    wait: "Ready right away",
    link: { href: "https://steamcommunity.com/dev/apikey", label: "Get a Steam Web API key" },
    steps: [
      "Get a free Web API key (any domain name works, e.g. localhost) and paste it below.",
      "Paste your profile link below (steamcommunity.com/id/… or /profiles/…).",
      "In Steam: Profile → Edit Profile → Privacy, set Game details to Public.",
    ],
    pick: ["Game details: Public"],
    heads: [
      "With Game details private, Steam returns no games at all.",
      "Steam keeps lifetime playtime only, so hours start counting by day from the first sync.",
    ],
  },
};
