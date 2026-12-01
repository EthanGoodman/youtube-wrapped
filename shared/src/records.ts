/**
 * The only history My Media Shelf keeps for a person. Browser mappers turn an export into these
 * records and drop everything else; the Worker parses every upload with these same schemas, and
 * `.strict()` rejects any key that isn't listed here.
 *
 * Never add a field that names or locates a person or their household: profile or account names,
 * emails, IPs, country/city/zip/ISP, device names or user agents, platform account ids, search
 * queries, messages, payment details. `test/records.test.ts` fails if a forbidden name shows up.
 */
import { z } from "zod";

/** Bump when a record shape changes; stored in every history file so old files can be upgraded. */
export const SCHEMA_VERSION = 1;

export const APPS = ["youtube", "netflix", "prime_video", "crunchyroll", "spotify", "steam", "epic", "playstation"] as const;
export const GAME_APPS = ["steam", "epic", "playstation"] as const;
export const App = z.enum(APPS);
export const GameApp = z.enum(GAME_APPS);
export type App = z.infer<typeof App>;
export type GameApp = z.infer<typeof GameApp>;

/** Only what a stat uses. Add a flag here when a stat needs it, never "just in case". */
export const PLAY_FLAGS = [
  "skipped", "shuffle", "short", "background", "live", "finished",
  "music",        // YouTube: played through YouTube Music
  "unavailable",  // YouTube: the export had no channel for it (removed or private when exported)
  "not_stream",   // Spotify: played under 30 seconds, so not a stream (counted per track as a skip)
] as const;
export const PlayFlag = z.enum(PLAY_FLAGS);

/** A public catalog id: TMDB id, YouTube video id, Spotify track URI, Crunchyroll episode id… */
const CatalogId = z.string().min(1).max(200);
/** A local calendar day, YYYY-MM-DD. */
const Day = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
/** UTC seconds. */
const Epoch = z.number().int().nonnegative();
/** UTC seconds with the export's own precision (Takeout has milliseconds; watch-time gaps depend on them). */
const PreciseEpoch = z.number().nonnegative().finite();
const TzOffset = z.number().int().min(-840).max(840);
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
/** Public text about a title (a video's name, a channel's name, an ad's landing page), never typed by the person. */
const PublicText = z.string().min(1).max(500);

/**
 * One watch or listen. `day` is always known; the start time and length only when the export says
 * so (Netflix's quick download gives dates alone), so nothing is guessed.
 */
export const Play = z
  .object({
    app: App,
    item_id: CatalogId,
    day: Day,
    started_at: PreciseEpoch.nullable(),
    tz_offset_min: TzOffset.nullable(),
    duration_s: z.number().int().min(0).max(86_400).nullable(),
    flags: z.array(PlayFlag).max(PLAY_FLAGS.length),
  })
  .strict();

/**
 * Lifetime playtime for one game: exact, never spread onto dates. Where the platform says so: when you got it
 * (Epic), first played it and how many times (PlayStation).
 */
export const Game = z
  .object({
    app: GameApp,
    game_id: CatalogId,
    minutes_total: z.number().int().nonnegative(),
    last_played_date: Day.nullable(),
    acquired_date: Day.nullable().optional(),
    first_played_date: Day.nullable().optional(),
    plays: z.number().int().nonnegative().nullable().optional(),
  })
  .strict();

/** A game's lifetime minutes as seen on one day, going forward. */
export const GameSnapshot = z
  .object({
    app: GameApp,
    game_id: CatalogId,
    day: Day,
    minutes: z.number().int().nonnegative(),
  })
  .strict();

export const Achievement = z
  .object({
    app: GameApp,
    game_id: CatalogId,
    achievement_id: z.string().min(1).max(200),
    unlocked_at: Epoch,
    /** PlayStation trophies' grade. */
    kind: z.enum(["platinum", "gold", "silver", "bronze"]).nullable().optional(),
  })
  .strict();

/** One import or sign-in fetch. No file names; the hash spots a file imported twice. */
export const ImportRecord = z
  .object({
    app: App,
    imported_at: Epoch,
    rows: z.number().int().nonnegative(),
    route: z.enum(["export", "sign_in"]),
    file_sha256: Sha256.nullable(),
  })
  .strict();

/**
 * Prime Video "whose viewing" choices. Device names never leave the browser: only keyed hashes
 * (HMAC-SHA256 with a per-user key), so a re-import can pre-tick the same devices.
 */
export const PrimeChoice = z
  .object({
    skip: z.array(z.string().min(1).max(300)).max(20_000),
    device_keys: z.array(Sha256).max(200),
  })
  .strict();

/**
 * Things in a history that aren't plays, kept so pages that count them (Ads, Records) stay the same:
 * YouTube ads you were shown, homepage ad views, ad clicks, surveys, community posts.
 * `brand` is the advertiser (channel or website); `title` is only kept for ad clicks (the ad's landing page).
 */
export const EVENT_KINDS = ["ad", "ad_impression", "ad_click", "survey", "post", "other"] as const;
export const Event = z
  .object({
    app: App,
    kind: z.enum(EVENT_KINDS),
    item_id: CatalogId.nullable(),
    day: Day,
    started_at: PreciseEpoch,
    tz_offset_min: TzOffset,
    brand: PublicText.nullable(),
    title: PublicText.nullable(),
  })
  .strict()
  .refine((e) => e.title === null || e.kind === "ad_click", { message: "only ad clicks keep a title" });

/**
 * What the export itself said an item was called, for items the public catalog can't name (YouTube
 * videos deleted or made private since, Netflix titles, Spotify tracks). Keyed by item_id. `album` is a
 * track's album (Spotify), the only way to group tracks into albums.
 */
export const Label = z
  .object({
    title: PublicText.nullable(),
    creator_id: CatalogId.nullable(),
    creator: PublicText.nullable(),
    album: PublicText.nullable().optional(),
  })
  .strict();

const MAX_ROWS = 2_000_000;

/** Everything stored for one person and one app: `history/<user_id>/<app>.json.gz` in R2. */
export const HistoryFile = z
  .object({
    schema: z.literal(SCHEMA_VERSION),
    app: App,
    plays: z.array(Play).max(MAX_ROWS),
    games: z.array(Game).max(100_000),
    snapshots: z.array(GameSnapshot).max(MAX_ROWS),
    achievements: z.array(Achievement).max(MAX_ROWS),
    events: z.array(Event).max(MAX_ROWS),
    labels: z.record(CatalogId, Label).refine((l) => Object.keys(l).length <= 500_000, "too many labels"),
    prime_choice: PrimeChoice.nullable(),
  })
  .strict()
  .superRefine((file, ctx) => {
    const lists = [file.plays, file.games, file.snapshots, file.achievements, file.events] as { app: string }[][];
    if (lists.some((list) => list.some((r) => r.app !== file.app))) {
      ctx.addIssue({ code: "custom", message: "every record must belong to the file's app" });
    }
    if (file.prime_choice !== null && file.app !== "prime_video") {
      ctx.addIssue({ code: "custom", message: "prime_choice is only for prime_video" });
    }
  });

export type Play = z.infer<typeof Play>;
export type Game = z.infer<typeof Game>;
export type GameSnapshot = z.infer<typeof GameSnapshot>;
export type Achievement = z.infer<typeof Achievement>;
export type ImportRecord = z.infer<typeof ImportRecord>;
export type PrimeChoice = z.infer<typeof PrimeChoice>;
export type Event = z.infer<typeof Event>;
export type Label = z.infer<typeof Label>;
export type HistoryFile = z.infer<typeof HistoryFile>;

/** Every schema above, for tests that walk them. */
export const ALL_SCHEMAS = { Play, Game, GameSnapshot, Achievement, ImportRecord, PrimeChoice, Event, Label, HistoryFile } as const;
