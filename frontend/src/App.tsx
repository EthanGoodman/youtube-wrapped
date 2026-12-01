import { useEffect } from "react";
import { useBuildCheck } from "./useBuildCheck";
import { GAME_PLATFORMS, SOCIAL_PLATFORMS } from "./families";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { Hub } from "./pages/Hub";
import { Sources } from "./pages/Sources";
import { ProfilePage, isProfilePath } from "./profile/ProfilePage";
import { AccountPage, ForgotPage, LoginPage, ResetPage, SignupPage, VerifyPage, WelcomePage } from "./account/AccountPages";
import { WrappedPage } from "./wrapped/Wrapped";
import { ExplorePage, FriendsPage } from "./social/pages";
import { OverviewPage } from "./overview/OverviewPage";
import { ShowsOverviewPage } from "./overview/ShowsOverviewPage";
import { MusicOverviewPage } from "./overview/MusicOverviewPage";
import { GamesOverviewPage } from "./overview/GamesOverviewPage";
import { SocialActivityPage, SocialOverviewPage, SocialPeoplePage } from "./overview/SocialPages";
import { AchievementsPage, AllGamesPage, GameDetailPage } from "./overview/GamePages";
import { HowFarPage } from "./overview/HowFarPage";
import { AnimePage } from "./overview/AnimePage";
import { ShowDetailPage } from "./overview/ShowDetailPage";
import { TopPage } from "./overview/TopPage";
import { PatternsPage } from "./overview/PatternsPage";
import { RecordsPage } from "./overview/RecordsPage";
import { EvolutionPage } from "./overview/EvolutionPage";
import { AdsPage, SearchPage } from "./overview/MorePages";
import { AlbumDetailPage, CategoryDetailPage, ChannelDetailPage, GenreDetailPage, VideoDetailPage, YearDetailPage } from "./overview/DetailPages";
import { HAS_SOCIAL, usePlatforms } from "./api";
import { HubLink, PLATFORM_IDS, setVocab, useCapability } from "./platform";
import { applyThemeColors, themeOf } from "./themes";

/** Platforms on the new stats pages (the rest keep the old layout until they move over). */
const SHOWS_NEW = ["netflix", "crunchyroll", "prime_video"];
const MUSIC_NEW = ["spotify"];
const GAMES_NEW = GAME_PLATFORMS;
const SOCIAL = SOCIAL_PLATFORMS;
const NEW_LOOK = ["youtube", ...SHOWS_NEW, ...MUSIC_NEW, ...GAMES_NEW];

/** Sections of a platform. Old single-platform links (/top/channels, …) redirect to /youtube/… */
const SECTIONS = ["top", "patterns", "records", "evolution", "ads", "search", "channel", "video", "category",
                  "genre", "year", "wrapped"];

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

export function App() {
  return (
    <>
      <ScrollToTop />
      <BuildCheck />
      <Routes>
        <Route path="/" element={<HubPage />} />
        <Route path="/sources" element={<HubPage page={<Sources />} />} />
        <Route path="/login" element={<HubPage page={<LoginPage />} />} />
        <Route path="/signup" element={<HubPage page={<SignupPage />} />} />
        <Route path="/verify" element={<HubPage page={<VerifyPage />} />} />
        <Route path="/forgot" element={<HubPage page={<ForgotPage />} />} />
        <Route path="/reset" element={<HubPage page={<ResetPage />} />} />
        <Route path="/account" element={<HubPage page={<AccountPage />} />} />
        <Route path="/welcome" element={<HubPage page={<WelcomePage />} />} />
        <Route path="/explore" element={HAS_SOCIAL ? <HubPage page={<ExplorePage />} /> : <Navigate to="/" replace />} />
        <Route path="/friends" element={HAS_SOCIAL ? <HubPage page={<FriendsPage />} /> : <Navigate to="/" replace />} />
        <Route path="/:platform/*" element={<PlatformOrProfile />} />
      </Routes>
    </>
  );
}

/** Pages outside any platform (hub, data sources): neutral theme. */
function HubPage({ page = <Hub /> }: { page?: React.ReactNode }) {
  useEffect(() => {
    document.documentElement.removeAttribute("data-theme");
    document.title = "My Media Shelf";
    applyThemeColors(null);
  }, []);
  return <>{page}</>;
}

/** Everything under /<platform>/: checks the platform, applies its theme, routes its pages. */
/** /@ada is a person's profile; /netflix is an app. */
function PlatformOrProfile() {
  const { platform } = useParams();
  if (isProfilePath(platform)) return HAS_SOCIAL ? <HubPage page={<ProfilePage username={platform.slice(1)} />} /> : <Navigate to="/" replace />;
  return <PlatformApp />;
}

function PlatformApp() {
  const { platform = "" } = useParams();
  const { pathname, search } = useLocation();
  const platforms = usePlatforms().data;
  const info = platforms?.find((p) => p.id === platform);

  // apply the platform's theme before its pages render
  const theme = info?.theme ?? platform;
  if (PLATFORM_IDS.includes(platform)) {
    const t = info ? themeOf(info) : null;
    document.documentElement.setAttribute("data-theme", theme);
    applyThemeColors(t);
    setVocab(info?.vocab ?? null, info?.name);
  }
  // the browser tab says which platform you're on
  useEffect(() => {
    document.title = info ? `${info.name} · My Media Shelf` : "My Media Shelf";
  }, [info]);

  if (!PLATFORM_IDS.includes(platform)) {
    if (!platforms) return null;  // a platform added on the server may not be known yet
    if (SECTIONS.includes(platform)) return <Navigate to={`/youtube${pathname}${search}`} replace />;
    return <NotFound />;
  }
  if (info && !info.implemented) return <NotSupported name={info.name} issue={info.issue} />;
  if (info && !info.has_data) return <Navigate to="/" replace />;

  return (
    <Routes>
      {/* YouTube is first on the new Overview (its own frame); the others keep their home until we generalize it */}
      <Route index element={platform === "youtube" ? <OverviewPage /> : SHOWS_NEW.includes(platform) ? <ShowsOverviewPage /> : MUSIC_NEW.includes(platform) ? <MusicOverviewPage /> : GAMES_NEW.includes(platform) ? <GamesOverviewPage /> : SOCIAL.includes(platform) ? <SocialOverviewPage /> : <Navigate to="/" replace />} />
      <Route path="people" element={SOCIAL.includes(platform) ? <SocialPeoplePage /> : <Navigate to=".." replace />} />
      <Route path="activity" element={SOCIAL.includes(platform) ? <SocialActivityPage /> : <Navigate to=".." replace />} />
      <Route path="top/:kind" element={SOCIAL.includes(platform) ? <Navigate to=".." replace /> : GAMES_NEW.includes(platform) ? <AllGamesPage /> : NEW_LOOK.includes(platform) ? <TopPage /> : <Navigate to=".." replace />} />
      <Route path="shows" element={<Gate capability="series">{SHOWS_NEW.includes(platform) ? <HowFarPage /> : <Navigate to=".." replace />}</Gate>} />
      <Route path="anime" element={<Gate capability="anime">{SHOWS_NEW.includes(platform) ? <AnimePage /> : <Navigate to=".." replace />}</Gate>} />
      <Route path="patterns" element={SOCIAL.includes(platform) ? <Navigate to=".." replace /> : GAMES_NEW.includes(platform) ? <Navigate to=".." replace /> : NEW_LOOK.includes(platform) ? <PatternsPage /> : <Navigate to=".." replace />} />
      <Route path="records" element={SOCIAL.includes(platform) ? <Navigate to=".." replace /> : GAMES_NEW.includes(platform) ? <Navigate to=".." replace /> : NEW_LOOK.includes(platform) ? <RecordsPage /> : <Navigate to=".." replace />} />
      <Route path="evolution" element={SOCIAL.includes(platform) ? <Navigate to=".." replace /> : GAMES_NEW.includes(platform) ? <Navigate to=".." replace /> : NEW_LOOK.includes(platform) ? <EvolutionPage /> : <Navigate to=".." replace />} />
      <Route path="ads" element={<Gate capability="ads">{platform === "youtube" ? <AdsPage /> : <Navigate to=".." replace />}</Gate>} />
      <Route path="search" element={<Gate capability="search">{platform === "youtube" ? <SearchPage /> : <Navigate to=".." replace />}</Gate>} />
      <Route path="channel/:id" element={SHOWS_NEW.includes(platform) ? <ShowDetailPage /> : GAMES_NEW.includes(platform) ? <GameDetailPage /> : platform === "youtube" || MUSIC_NEW.includes(platform) ? <ChannelDetailPage /> : <Navigate to=".." replace />} />
      <Route path="video/:id" element={GAMES_NEW.includes(platform) ? <GameRedirect /> : NEW_LOOK.includes(platform) ? <VideoDetailPage /> : <Navigate to=".." replace />} />
      <Route path="category/:id" element={platform === "youtube" ? <CategoryDetailPage /> : <Navigate to=".." replace />} />
      <Route path="genre/:topic" element={NEW_LOOK.includes(platform) ? <GenreDetailPage /> : <Navigate to=".." replace />} />
      <Route path="year/:year" element={NEW_LOOK.includes(platform) ? <YearDetailPage /> : <Navigate to=".." replace />} />
      <Route path="achievements" element={GAMES_NEW.includes(platform) ? <AchievementsPage /> : <Navigate to=".." replace />} />
      <Route path="album/:id" element={MUSIC_NEW.includes(platform) ? <AlbumDetailPage /> : <Navigate to=".." replace />} />
      <Route path="wrapped" element={<WrappedPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

/** Pages that only exist on platforms with that data (e.g. ads on YouTube). */
function Gate({ capability, children }: { capability: string; children: React.ReactNode }) {
  return useCapability(capability) ? <>{children}</> : <Navigate to=".." replace />;
}

/** A page on the shelf's own dark backdrop: a big Bebas line, a sentence, and the way back. */
function ShelfMessage({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-start justify-center gap-5 bg-[#141312] px-4 font-shelf-sans text-[#EDE7DC] sm:px-12">
      <h1 className="m-0 font-shelf-display font-normal uppercase leading-[0.85]" style={{ fontSize: "clamp(56px, 10vw, 120px)" }}>{title}</h1>
      {children}
      <HubLink to="/" className="shelf-focus text-[16px] font-medium text-[#EDE7DC] underline underline-offset-4">Back to the shelf</HubLink>
    </div>
  );
}

function NotSupported({ name, issue }: { name: string; issue: number | null }) {
  return (
    <ShelfMessage title={`${name} is coming soon`}>
      {issue && (
        <a className="shelf-focus font-shelf-mono text-[13px] uppercase text-[#A39B8D] underline underline-offset-4"
           href={`https://github.com/EthanGoodman/youtube-wrapped/issues/${issue}`} target="_blank" rel="noreferrer noopener">Follow progress (#{issue}) ↗</a>
      )}
    </ShelfMessage>
  );
}

function NotFound() {
  return <ShelfMessage title="Not on the shelf"><p className="m-0 max-w-md text-[18px] text-[#C9C2B5]">There's no page here.</p></ShelfMessage>;
}

function BuildCheck() {
  useBuildCheck();
  return null;
}

/** A game is both the thing played and the thing returned to: its one page is the game page. */
function GameRedirect() {
  const { id = "" } = useParams();
  const { search } = useLocation();
  return <Navigate to={`../channel/${encodeURIComponent(id)}${search}`} replace />;
}
