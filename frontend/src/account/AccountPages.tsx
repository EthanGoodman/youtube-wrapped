/* Sign up, log in, confirm email, forgot / reset password, and account settings (password, two-factor,
   Google, devices, activity, delete). Same look as the shelf: near-black, cream, Bebas + DM Mono, with
   forms on cream paper. Tokens from email links arrive after # so they never reach server logs. */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, deleteAccount, deleteAllAppData, getJson, HAS_SOCIAL, logIn, logOut, logOutEverywhere, sendJson } from "../api";
import { fetchMe, ME_KEY } from "../data/session";
import { HubLink } from "../platform";
import { MainNav } from "../social/parts";

const INK = "#1A1714";
const PAPER = "#F4EEE3";
const SOFT = "#5C5348";
const RED = "#B8322A";
const TEAL = "#2E6B63";

export interface Me {
  id: string; email: string; username: string; email_verified: boolean; has_password: boolean;
  two_factor: boolean; recovery_codes_left: number; google: boolean; needs_username: boolean;
}

export function useMe() {
  return useQuery<{ user: Me | null; google_available: boolean }, ApiError>({
    queryKey: ME_KEY, queryFn: () => fetchMe<Me>(), staleTime: 30_000,
  });
}

const errText = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong. Try again.");

// ------------------------------------------------------------------ frame and form bits

function Frame({ title, children, wide = false }: { title: string; children: React.ReactNode; wide?: boolean }) {
  const [params] = useSearchParams();
  const msg = params.get("msg");
  return (
    <div className="min-h-screen bg-[#141312] font-shelf-sans text-[#EDE7DC]">
      <div className="shelf-page mx-auto max-w-[1344px] px-4 pb-16 pt-8 sm:px-6 lg:px-12">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <HubLink to="/" className="shelf-focus font-shelf-display text-[30px] uppercase leading-none tracking-[0.06em] text-[#EDE7DC] no-underline">
            My Media Shelf
          </HubLink>
          <MainNav />
        </header>
        <h1 className="m-0 mt-10 font-shelf-display font-normal uppercase leading-[0.85] sm:mt-14" style={{ fontSize: "clamp(56px, min(9vw, 14vh), 120px)" }}>
          {title}
        </h1>
        {msg && <p role="status" className="mt-6 max-w-xl border-2 border-[#E2A93B] p-4 text-[16px]">{msg}</p>}
        <div className={`mt-8 ${wide ? "" : "max-w-xl"}`}>{children}</div>
      </div>
    </div>
  );
}

function Paper({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <section className="border-2 p-5 sm:p-7" style={{ background: PAPER, color: INK, borderColor: INK }}>
      {title && <h2 className="m-0 mb-4 font-shelf-display text-[32px] font-normal uppercase leading-none">{title}</h2>}
      {children}
    </section>
  );
}

function Field({ label, hint, ...input }: React.InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) {
  const [show, setShow] = useState(false);
  const isPw = input.type === "password";
  return (
    <label className="mb-4 flex flex-col gap-1.5">
      <span className="font-shelf-mono text-[12px] uppercase tracking-[0.04em]" style={{ color: SOFT }}>{label}</span>
      <span className="flex">
        <input {...input} type={isPw && show ? "text" : input.type} spellCheck={false}
               className="shelf-focus h-12 min-w-0 flex-1 border-2 bg-[#FBF6EC] px-3 text-[16px] outline-none" style={{ borderColor: INK }} />
        {isPw && (
          <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"}
                  className="shelf-focus -ml-0.5 h-12 border-2 px-3 font-shelf-mono text-[12px] uppercase" style={{ borderColor: INK }}>
            {show ? "Hide" : "Show"}
          </button>
        )}
      </span>
      {hint && <span className="text-[14px]" style={{ color: SOFT }}>{hint}</span>}
    </label>
  );
}

function Submit({ children, busy, danger = false }: { children: React.ReactNode; busy?: boolean; danger?: boolean }) {
  return (
    <button type="submit" disabled={busy}
            className="shelf-focus inline-flex h-12 items-center px-6 text-[16px] font-bold disabled:opacity-50"
            style={{ background: danger ? RED : INK, color: danger ? "#fff" : PAPER }}>
      {busy ? "One moment…" : children}
    </button>
  );
}

function Btn({ children, onClick, danger = false }: { children: React.ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick}
            className="shelf-focus inline-flex h-11 items-center border-2 px-5 text-[15px] font-bold"
            style={{ borderColor: danger ? RED : INK, color: danger ? RED : INK }}>
      {children}
    </button>
  );
}

function Note({ text, error = false }: { text: string | null; error?: boolean }) {
  if (!text) return null;
  return <p role={error ? "alert" : "status"} className="m-0 mt-4 text-[15px]" style={{ color: error ? RED : TEAL }}>{text}</p>;
}

/** A form that posts JSON and shows the answer. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  async function run<T>(fn: () => Promise<T>, ok?: (r: T) => string | void): Promise<T | null> {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fn();
      const text = ok?.(r);
      if (text) setMsg({ text, error: false });
      return r;
    } catch (e) {
      setMsg({ text: errText(e), error: true });
      return null;
    } finally {
      setBusy(false);
    }
  }
  return { busy, msg, run, setMsg };
}

function GoogleButton({ label }: { label: string }) {
  const me = useMe();
  if (!me.data?.google_available) return null;
  return (
    <>
      <a href="/api/account/google/start"
         className="shelf-focus flex h-12 w-full items-center justify-center gap-3 border-2 text-[16px] font-bold no-underline"
         style={{ borderColor: INK, color: INK, background: "#FBF6EC" }}>
        <span aria-hidden className="font-shelf-display text-[22px] leading-none">G</span> {label}
      </a>
      <div className="my-5 flex items-center gap-3 font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>
        <span className="h-0.5 flex-1" style={{ background: "#D9CFBC" }} /> or with email <span className="h-0.5 flex-1" style={{ background: "#D9CFBC" }} />
      </div>
    </>
  );
}

// ------------------------------------------------------------------ pages

export function SignupPage() {
  const a = useAction();
  const [done, setDone] = useState<string | null>(null);
  const [f, setF] = useState({ email: "", username: "", password: "" });
  useMe();
  return (
    <Frame title="Make an account">
      <Paper>
        {done ? <p className="m-0 text-[17px]">{done}</p> : (
          <>
            <GoogleButton label="Continue with Google" />
            <form onSubmit={(e) => { e.preventDefault(); a.run(() => sendJson<{ detail: string }>("POST", "/api/account/signup", f), (r) => { setDone(r.detail); }); }}>
              <Field label="Email" type="email" autoComplete="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
              <Field label="Username" autoComplete="username" required minLength={3} maxLength={30} value={f.username}
                     onChange={(e) => setF({ ...f, username: e.target.value.toLowerCase() })} hint="3 to 30 letters, numbers, dots or underscores. Shown on your profile." />
              <Field label="Password" type="password" autoComplete="new-password" required minLength={15} maxLength={128} value={f.password}
                     onChange={(e) => setF({ ...f, password: e.target.value })} hint="At least 15 characters. A few unrelated words in a row works well." />
              <Submit busy={a.busy}>Make my account</Submit>
              <Note text={a.msg?.text ?? null} error={a.msg?.error} />
            </form>
          </>
        )}
      </Paper>
      <p className="mt-6 text-[16px]">Already have one? <HubLink to="/login" className="shelf-focus text-[#EDE7DC] underline underline-offset-4">Log in</HubLink></p>
    </Frame>
  );
}

export function LoginPage() {
  const a = useAction();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [f, setF] = useState({ login: "", password: "", code: "", recovery_code: "" });
  const [twoFactor, setTwoFactor] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  useMe();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    a.setMsg(null);
    try {
      await logIn({
        login: f.login, password: f.password,
        code: twoFactor && !useRecovery ? f.code : undefined, recovery_code: twoFactor && useRecovery ? f.recovery_code : undefined,
      });
      await qc.invalidateQueries({ queryKey: ["me"] });
      navigate("/");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && /code/i.test(err.message) && f.password) setTwoFactor(true);
      a.setMsg({ text: errText(err), error: true });
    }
  }
  return (
    <Frame title="Log in">
      <Paper>
        {!twoFactor && <GoogleButton label="Log in with Google" />}
        <form onSubmit={submit}>
          {!twoFactor ? (
            <>
              <Field label="Email or username" autoComplete="username" required value={f.login} onChange={(e) => setF({ ...f, login: e.target.value })} />
              <Field label="Password" type="password" autoComplete="current-password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
            </>
          ) : useRecovery ? (
            <Field label="Recovery code" autoComplete="off" required value={f.recovery_code} onChange={(e) => setF({ ...f, recovery_code: e.target.value })} hint="One of the codes you saved when you turned on two-factor sign-in." />
          ) : (
            <Field label="Code from your authenticator app" inputMode="numeric" autoComplete="one-time-code" required maxLength={8}
                   value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />
          )}
          <Submit busy={a.busy}>{twoFactor ? "Confirm" : "Log in"}</Submit>
          {twoFactor && (
            <button type="button" onClick={() => setUseRecovery((u) => !u)} className="shelf-focus ml-4 text-[15px] underline underline-offset-4">
              {useRecovery ? "Use the app code instead" : "Use a recovery code"}
            </button>
          )}
          <Note text={a.msg?.text ?? null} error={a.msg?.error} />
        </form>
      </Paper>
      <p className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-[16px]">
        <HubLink to="/forgot" className="shelf-focus text-[#EDE7DC] underline underline-offset-4">Forgot your password?</HubLink>
        <HubLink to="/signup" className="shelf-focus text-[#EDE7DC] underline underline-offset-4">Make an account</HubLink>
      </p>
    </Frame>
  );
}

/** The token from an email link: after #, so it never shows up in server logs or Referer headers. */
function useLinkToken(): string {
  const [token] = useState(() => window.location.hash.slice(1));
  useEffect(() => {
    if (window.location.hash) history.replaceState(null, "", window.location.pathname);   // out of the address bar and history
  }, []);
  return token;
}

export function VerifyPage() {
  const token = useLinkToken();
  const a = useAction();
  useEffect(() => {
    if (token) a.run(() => sendJson<{ detail: string }>("POST", "/api/account/verify", { token }), (r) => r.detail);
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Frame title="Confirm email">
      <Paper>
        <p className="m-0 text-[17px]">{a.busy ? "Checking your link…" : !token ? "Open the link from your email to confirm." : a.msg?.text}</p>
        {a.msg && !a.msg.error && <p className="m-0 mt-4"><HubLink to="/login" className="shelf-focus underline underline-offset-4" style={{ color: INK }}>Log in</HubLink></p>}
      </Paper>
    </Frame>
  );
}

export function ForgotPage() {
  const a = useAction();
  const [email, setEmail] = useState("");
  useMe();
  return (
    <Frame title="Forgot password">
      <Paper>
        <form onSubmit={(e) => { e.preventDefault(); a.run(() => sendJson<{ detail: string }>("POST", "/api/account/forgot", { email }), (r) => r.detail); }}>
          <Field label="Your account's email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <Submit busy={a.busy}>Send a reset link</Submit>
          <Note text={a.msg?.text ?? null} error={a.msg?.error} />
        </form>
      </Paper>
    </Frame>
  );
}

export function ResetPage() {
  const token = useLinkToken();
  const a = useAction();
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  useMe();
  return (
    <Frame title="New password">
      <Paper>
        {done ? (
          <p className="m-0 text-[17px]">{a.msg?.text} <HubLink to="/login" className="shelf-focus underline underline-offset-4" style={{ color: INK }}>Log in</HubLink></p>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); a.run(() => sendJson<{ detail: string }>("POST", "/api/account/reset", { token, password }), (r) => { setDone(true); return r.detail; }); }}>
            <Field label="New password" type="password" autoComplete="new-password" required minLength={8} maxLength={128}
                   value={password} onChange={(e) => setPassword(e.target.value)} hint="At least 15 characters (8 if you use two-factor sign-in)." />
            <Submit busy={a.busy}>Save new password</Submit>
            <Note text={a.msg?.text ?? null} error={a.msg?.error} />
          </form>
        )}
      </Paper>
    </Frame>
  );
}

/** First Google sign-in: pick the username people will see (a suggestion from the email is filled in). */
export function WelcomePage() {
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const a = useAction();
  const [name, setName] = useState<string | null>(null);
  const u = me.data?.user;
  useEffect(() => {
    if (me.data && !me.data.user) navigate("/login", { replace: true });
  }, [me.data, navigate]);
  const value = name ?? u?.username ?? "";
  return (
    <Frame title="Pick a username">
      <Paper>
        <p className="m-0 mb-5 text-[17px]">This is the name people see on your profile. We suggested one from your email; keep it or make it yours. You can change it later.</p>
        <form onSubmit={(e) => {
          e.preventDefault();
          a.run(() => sendJson("POST", "/api/account/username", { username: value }), () => {
            qc.invalidateQueries({ queryKey: ["me"] }).then(() => navigate("/"));
          });
        }}>
          <Field label="Username" autoComplete="username" required minLength={3} maxLength={30} value={value}
                 onChange={(e) => setName(e.target.value.toLowerCase())} hint="3 to 30 letters, numbers, dots or underscores." />
          <Submit busy={a.busy}>That's me</Submit>
          <Note text={a.msg?.text ?? null} error={a.msg?.error} />
        </form>
      </Paper>
    </Frame>
  );
}

/** The username line on the account page, with a quiet way to change it. */
function UsernameLine({ u, onDone }: { u: Me; onDone: () => void }) {
  const a = useAction();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(u.username);
  if (!editing) {
    return (
      <p className="m-0 text-[17px]"><strong>@{u.username}</strong>
        <button type="button" onClick={() => setEditing(true)} className="shelf-focus ml-3 font-shelf-mono text-[12px] uppercase underline underline-offset-4" style={{ color: SOFT }}>Change</button>
      </p>
    );
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); a.run(() => sendJson("POST", "/api/account/username", { username: name }), () => { setEditing(false); onDone(); }); }}>
      <Field label="Username" autoComplete="username" required minLength={3} maxLength={30} value={name} onChange={(e) => setName(e.target.value.toLowerCase())} />
      <div className="flex flex-wrap gap-2"><Submit busy={a.busy}>Save</Submit><Btn onClick={() => { setEditing(false); setName(u.username); a.setMsg(null); }}>Cancel</Btn></div>
      <Note text={a.msg?.text ?? null} error={a.msg?.error} />
    </form>
  );
}

// ------------------------------------------------------------------ account settings

interface Session { current: boolean; created_at: number; last_seen: number; device: string | null }
interface Activity { event: string; at: number; ip: string | null }

const EVENTS: Record<string, string> = {
  "login:password": "Logged in", "login:google": "Logged in with Google", login_failed: "Wrong password entered",
  "2fa_failed": "Wrong two-factor code", signup: "Account made", "signup:google": "Account made with Google",
  email_verified: "Email confirmed", password_changed: "Password changed", password_reset: "Password reset",
  reset_requested: "Password reset requested", "2fa_enabled": "Two-factor sign-in turned on", "2fa_disabled": "Two-factor sign-in turned off",
  recovery_code_used: "Recovery code used", recovery_codes_replaced: "New recovery codes made", logout_everywhere: "Signed out everywhere",
  google_linked: "Google connected", google_unlinked: "Google disconnected",
};
const when = (s: number) => new Date(s * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const SECTIONS = [
  { id: "account", label: "Account" },
  { id: "security", label: "Sign-in & security" },
  { id: "privacy", label: "Privacy" },
  { id: "devices", label: "Devices" },
  { id: "activity", label: "Activity" },
  { id: "data", label: "Your data" },
  { id: "delete", label: "Delete account" },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"];

export function AccountPage() {
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const section = (SECTIONS.find((x) => x.id === params.get("s"))?.id ?? "account") as SectionId;
  const refresh = () => qc.invalidateQueries({ queryKey: ["me"] });
  useEffect(() => {
    if (me.data && !me.data.user) navigate("/login", { replace: true });
  }, [me.data, navigate]);
  const u = me.data?.user;
  if (!u) return <Frame title="Account"><p className="text-[17px]">Loading…</p></Frame>;
  return (
    <Frame title="Account" wide>
      <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
        <nav aria-label="Account sections" className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 lg:mx-0 lg:flex-col lg:gap-0 lg:overflow-visible lg:px-0">
          {SECTIONS.filter((x) => x.id !== "privacy" || HAS_SOCIAL).map((x) => {
            const on = x.id === section;
            return (
              <button key={x.id} type="button" onClick={() => setParams({ s: x.id }, { replace: true })} aria-current={on ? "page" : undefined}
                      className={`shelf-focus shrink-0 whitespace-nowrap border-2 px-4 py-2.5 text-left font-shelf-display text-[22px] uppercase leading-none lg:border-0 lg:border-l-4 lg:px-4 lg:py-3 ${
                        on ? "border-[#EDE7DC] bg-[#EDE7DC] text-[#141312] lg:border-[#E2A93B] lg:bg-transparent lg:text-[#EDE7DC]" : "border-[#5C554B] text-[#A39B8D] hover:text-[#EDE7DC] lg:border-transparent"}`}
                      style={x.id === "delete" && !on ? { color: "#E07A6E" } : undefined}>
                {x.label}
              </button>
            );
          })}
        </nav>
        <div className="flex min-w-0 flex-col gap-5">
          {section === "account" && (
            <Paper title="Account">
              <UsernameLine u={u} onDone={refresh} />
              <p className="m-0 mt-1 text-[16px]">{u.email} {u.email_verified
                ? <span className="ml-2 px-2 py-0.5 font-shelf-mono text-[11px] uppercase" style={{ background: TEAL, color: PAPER }}>Confirmed</span>
                : <ResendVerify email={u.email} />}</p>
              {u.google && <p className="m-0 mt-2 font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>Signed in with Google</p>}
              <div className="mt-5 flex flex-wrap gap-2">
                <HubLink to={`/@${u.username}`} className="shelf-focus inline-flex h-11 items-center px-5 text-[15px] font-bold no-underline" style={{ background: INK, color: PAPER }}>Your profile</HubLink>
                <Btn onClick={async () => { await logOut(); await refresh(); navigate("/"); }}>Log out</Btn>
              </div>
            </Paper>
          )}
          {section === "security" && (
            <>
              <PasswordCard u={u} onDone={refresh} />
              {u.has_password && <TwoFactorCard u={u} onDone={refresh} />}
            </>
          )}
          {section === "privacy" && HAS_SOCIAL && <PrivacyCard />}
          {section === "devices" && <DevicesCard onDone={async () => { await refresh(); navigate("/login"); }} />}
          {section === "activity" && <ActivityCard />}
          {section === "data" && <DataCard />}
          {section === "delete" && <DeleteCard u={u} onDone={async () => { await refresh(); navigate("/"); }} />}
        </div>
      </div>
    </Frame>
  );
}

function ResendVerify({ email }: { email: string }) {
  const a = useAction();
  return (
    <span className="ml-2">
      <button type="button" className="shelf-focus font-shelf-mono text-[12px] uppercase underline underline-offset-4" style={{ color: RED }}
              onClick={() => a.run(() => sendJson<{ detail: string }>("POST", "/api/account/verify/resend", { email }), (r) => r.detail)}>
        Not confirmed · send the link again
      </button>
      <Note text={a.msg?.text ?? null} error={a.msg?.error} />
    </span>
  );
}

/** Sensitive changes need the password typed in the last 15 minutes; this asks for it when the server says so. */
function Reauth({ u, onDone }: { u: Me; onDone: () => void }) {
  const a = useAction();
  const [pw, setPw] = useState("");
  const [code, setCode] = useState("");
  if (!u.has_password) {
    return <p className="m-0 mt-3 text-[15px]">For your security, <a href="/api/account/google/start" className="underline">sign in with Google again</a> first.</p>;
  }
  return (
    <form className="mt-4 border-t-2 pt-4" style={{ borderColor: "#D9CFBC" }}
          onSubmit={(e) => { e.preventDefault(); a.run(() => sendJson("POST", "/api/account/reauth", { password: pw, code: code || undefined }), () => { onDone(); }); }}>
      <Field label="Confirm your password" type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} />
      {u.two_factor && <Field label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />}
      <Submit busy={a.busy}>Confirm</Submit>
      <Note text={a.msg?.text ?? null} error={a.msg?.error} />
    </form>
  );
}

const needsReauth = (e: unknown) => e instanceof ApiError && e.status === 403 && /confirm your password/i.test(e.message);

function PasswordCard({ u, onDone }: { u: Me; onDone: () => void }) {
  const a = useAction();
  const [f, setF] = useState({ current_password: "", new_password: "" });
  const [reauth, setReauth] = useState(false);
  return (
    <Paper title={u.has_password ? "Password" : "Add a password"}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        const r = await a.run(() => sendJson<{ detail: string }>("POST", "/api/account/password", { current_password: u.has_password ? f.current_password : undefined, new_password: f.new_password }), (x) => x.detail);
        if (r) { setF({ current_password: "", new_password: "" }); onDone(); }
      }}>
        {u.has_password && <Field label="Current password" type="password" autoComplete="current-password" required value={f.current_password} onChange={(e) => setF({ ...f, current_password: e.target.value })} />}
        <Field label="New password" type="password" autoComplete="new-password" required minLength={8} maxLength={128} value={f.new_password}
               onChange={(e) => setF({ ...f, new_password: e.target.value })} hint={u.two_factor ? "At least 8 characters." : "At least 15 characters."} />
        <Submit busy={a.busy}>{u.has_password ? "Change password" : "Add password"}</Submit>
        <Note text={a.msg?.text ?? null} error={a.msg?.error} />
      </form>
      {!u.has_password && a.msg?.error && /confirm/i.test(a.msg.text) && !reauth && <Btn onClick={() => setReauth(true)}>Confirm it's you</Btn>}
      {reauth && <Reauth u={u} onDone={() => setReauth(false)} />}
    </Paper>
  );
}

function TwoFactorCard({ u, onDone }: { u: Me; onDone: () => void }) {
  const a = useAction();
  const [setup, setSetup] = useState<{ secret: string; qr_svg: string } | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [reauth, setReauth] = useState(false);
  const [off, setOff] = useState({ password: "", code: "" });
  async function start() {
    try {
      a.setMsg(null);
      setSetup(await sendJson("POST", "/api/account/2fa/setup"));
    } catch (e) {
      if (needsReauth(e)) setReauth(true);
      else a.setMsg({ text: errText(e), error: true });
    }
  }
  async function newCodes() {
    try {
      setCodes((await sendJson<{ recovery_codes: string[] }>("POST", "/api/account/2fa/recovery-codes")).recovery_codes);
    } catch (e) {
      if (needsReauth(e)) setReauth(true);
      else a.setMsg({ text: errText(e), error: true });
    }
  }
  return (
    <Paper title="Two-factor sign-in">
      {codes ? (
        <>
          <p className="m-0 text-[16px]">Save these recovery codes somewhere safe. Each works once if you lose your phone. They won't be shown again.</p>
          <ul className="m-0 mt-4 grid list-none grid-cols-2 gap-2 p-0 font-shelf-mono text-[15px]">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
          <div className="mt-4"><Btn onClick={() => { setCodes(null); onDone(); }}>I saved them</Btn></div>
        </>
      ) : u.two_factor ? (
        <>
          <p className="m-0 text-[16px]">On. Signing in with your password also asks for a code from your authenticator app. {u.recovery_codes_left} recovery codes left.</p>
          <div className="mt-4 flex flex-wrap gap-2"><Btn onClick={newCodes}>New recovery codes</Btn></div>
          <form className="mt-5 border-t-2 pt-4" style={{ borderColor: "#D9CFBC" }}
                onSubmit={(e) => { e.preventDefault(); a.run(() => sendJson<{ detail: string }>("POST", "/api/account/2fa/disable", { password: off.password, code: off.code }), (r) => { onDone(); return r.detail; }); }}>
            {u.has_password && <Field label="Password" type="password" autoComplete="current-password" required value={off.password} onChange={(e) => setOff({ ...off, password: e.target.value })} />}
            <Field label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" required value={off.code} onChange={(e) => setOff({ ...off, code: e.target.value })} />
            <Submit busy={a.busy} danger>Turn off two-factor</Submit>
          </form>
        </>
      ) : setup ? (
        <form onSubmit={(e) => { e.preventDefault(); a.run(() => sendJson<{ recovery_codes: string[] }>("POST", "/api/account/2fa/enable", { code }), (r) => { setCodes(r.recovery_codes); setSetup(null); }); }}>
          <p className="m-0 text-[16px]">Scan this with an authenticator app (Google Authenticator, 1Password, Authy…), then type the 6-digit code it shows.</p>
          {/* shown as an image, never inserted as markup: an <img> can't run scripts whatever the SVG holds */}
          <img alt="QR code for your authenticator app" className="mt-4 block w-[220px] border-2" style={{ borderColor: INK }}
               src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(setup.qr_svg)}`} />
          <p className="m-0 mt-3 break-all font-shelf-mono text-[13px]">Can't scan? Key: {setup.secret}</p>
          <div className="mt-4"><Field label="6-digit code" inputMode="numeric" autoComplete="one-time-code" required maxLength={8} value={code} onChange={(e) => setCode(e.target.value)} /></div>
          <Submit busy={a.busy}>Turn on</Submit>
        </form>
      ) : (
        <>
          <p className="m-0 text-[16px]">Off. Turn it on so a stolen password alone can't get into your account.</p>
          <div className="mt-4"><Btn onClick={start}>Set up two-factor</Btn></div>
        </>
      )}
      <Note text={a.msg?.text ?? null} error={a.msg?.error} />
      {reauth && <Reauth u={u} onDone={() => { setReauth(false); }} />}
    </Paper>
  );
}

/** Who can find you, and who you've blocked. */
function PrivacyCard() {
  const qc = useQueryClient();
  const a = useAction();
  const settings = useQuery<{ discoverable: boolean; leaderboard_public: boolean }, ApiError>({ queryKey: ["social-settings"], queryFn: () => getJson("/api/profile/social") });
  const blocks = useQuery<{ blocked: { username: string }[] }, ApiError>({ queryKey: ["blocks"], queryFn: () => getJson("/api/blocks") });
  const s = settings.data;
  const set = (change: Partial<{ discoverable: boolean; leaderboard_public: boolean }>) => s && a.run(async () => {
    const next = await sendJson<{ discoverable: boolean; leaderboard_public: boolean }>("PUT", "/api/profile/social", { ...s, ...change });
    qc.setQueryData(["social-settings"], next);
    qc.invalidateQueries({ queryKey: ["leaderboard"] });
  });
  const unblock = (name: string) => a.run(async () => {
    await sendJson("DELETE", `/api/blocks/${encodeURIComponent(name)}`);
    qc.invalidateQueries({ queryKey: ["blocks"] });
  });
  const row = (on: boolean, label: string, hint: string, flip: () => void) => (
    <li className="flex items-start justify-between gap-6 border-t py-4 first:border-t-0" style={{ borderColor: "#D9CFBC" }}>
      <span><span className="block text-[17px] font-bold">{label}</span><span className="mt-0.5 block text-[15px]" style={{ color: SOFT }}>{hint}</span></span>
      <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={a.busy} onClick={flip}
              className="shelf-focus relative mt-1 h-7 w-[52px] shrink-0 rounded-full border-2 transition-colors disabled:opacity-50" style={{ borderColor: INK, background: on ? "#2E6B63" : "#D9CFBC" }}>
        <span className="absolute top-[3px] h-[18px] w-[18px] rounded-full transition-[left] duration-150" style={{ background: PAPER, left: on ? 28 : 3, outline: `2px solid ${INK}` }} />
      </button>
    </li>
  );
  return (
    <>
      <Paper title="Who can find you">
        {!s ? <p className="m-0">Loading…</p> : (
          <ul className="m-0 list-none p-0">
            {row(s.discoverable, "Show me in Explore", "People can find you in search, taste matches and new shelves. Your friends can always find you.", () => set({ discoverable: !s.discoverable }))}
            {row(s.leaderboard_public, "Show me on the Everyone leaderboard", "Your hours can rank against anyone who also turned this on. Private accounts never show.", () => set({ leaderboard_public: !s.leaderboard_public }))}
          </ul>
        )}
        <Note text={a.msg?.text ?? null} error={a.msg?.error} />
      </Paper>
      <Paper title="Blocked">
        {!blocks.data ? <p className="m-0">Loading…</p> : !blocks.data.blocked.length ? (
          <p className="m-0 text-[16px]" style={{ color: SOFT }}>You haven't blocked anyone.</p>
        ) : (
          <ul className="m-0 list-none p-0">
            {blocks.data.blocked.map((b) => (
              <li key={b.username} className="flex items-center justify-between gap-4 border-t py-3 first:border-t-0" style={{ borderColor: "#D9CFBC" }}>
                <span className="font-bold">@{b.username}</span>
                <Btn onClick={() => unblock(b.username)}>Unblock</Btn>
              </li>
            ))}
          </ul>
        )}
      </Paper>
    </>
  );
}

function DevicesCard({ onDone }: { onDone: () => void }) {
  const q = useQuery<Session[], ApiError>({ queryKey: ["sessions"], queryFn: () => getJson("/api/account/sessions") });
  const a = useAction();
  return (
    <Paper title="Where you're signed in">
      <ul className="m-0 list-none p-0">
        {(q.data ?? []).map((s, i) => (
          <li key={i} className="border-t py-2.5 first:border-t-0 text-[15px]" style={{ borderColor: "#D9CFBC" }}>
            <span className="block truncate font-bold">{s.device ? s.device.slice(0, 80) : "Unknown device"}</span>
            <span className="font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>
              {s.current ? "This device · " : ""}last active {when(s.last_seen)}
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-4">
        <Btn onClick={() => a.run(() => logOutEverywhere(), () => { onDone(); })}>Sign out everywhere</Btn>
      </div>
      <Note text={a.msg?.text ?? null} error={a.msg?.error} />
    </Paper>
  );
}

function ActivityCard() {
  const q = useQuery<Activity[], ApiError>({ queryKey: ["activity"], queryFn: () => getJson("/api/account/activity") });
  return (
    <Paper title="Recent activity">
      <ul className="m-0 list-none p-0">
        {(q.data ?? []).map((e, i) => (
          <li key={i} className="flex flex-wrap justify-between gap-x-4 border-t py-2 first:border-t-0 text-[15px]" style={{ borderColor: "#D9CFBC" }}>
            <span style={{ color: /failed|2fa_failed/.test(e.event) ? RED : INK }}>{EVENTS[e.event] ?? e.event}</span>
            <span className="font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>{when(e.at)}{e.ip ? ` · ${e.ip}` : ""}</span>
          </li>
        ))}
      </ul>
    </Paper>
  );
}

/** Wiping every app's data (the shelf, not the account): warned in red, and only after typing DELETE. */
function DataCard() {
  const qc = useQueryClient();
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [done, setDone] = useState(false);
  return (
    <section className="border-2 p-5 sm:p-7" style={{ background: PAPER, color: INK, borderColor: RED }}>
      <h2 className="m-0 font-shelf-display text-[32px] font-normal uppercase leading-none" style={{ color: RED }}>Delete all app data</h2>
      {done ? <p className="m-0 mt-4 text-[16px]">Everything was deleted.</p> : !open ? (
        <div className="mt-4"><Btn danger onClick={() => setOpen(true)}>Delete all app data…</Btn></div>
      ) : (
        <form className="mt-4 max-w-xl" onSubmit={async (e) => {
          e.preventDefault();
          if (typed.trim().toUpperCase() !== "DELETE") return;
          if (await a.run(() => deleteAllAppData()) !== null) setDone(true);
          qc.invalidateQueries();
        }}>
          <p className="m-0 mb-4 text-[16px]"><strong style={{ color: RED }}>Are you sure?</strong> This removes every app's history, every file you uploaded and every saved key. Your whole shelf is gone and it can't be undone. Your account stays.</p>
          <Field label="Type DELETE to confirm" required value={typed} onChange={(e) => setTyped(e.target.value)} />
          {typed.trim().toUpperCase() === "DELETE" ? <Submit busy={a.busy} danger>Delete all app data</Submit> : <span className="font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>Type DELETE to continue</span>}
          <Note text={a.msg?.text ?? null} error={a.msg?.error} />
        </form>
      )}
    </section>
  );
}

function DeleteCard({ u, onDone }: { u: Me; onDone: () => void }) {
  const a = useAction();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ password: "", code: "", typed: "" });
  const [reauth, setReauth] = useState(false);
  return (
    <section className="border-2 p-5 sm:p-7" style={{ background: PAPER, color: INK, borderColor: RED }}>
      <h2 className="m-0 font-shelf-display text-[32px] font-normal uppercase leading-none" style={{ color: RED }}>Delete your account</h2>
      {!open ? (
        <div className="mt-4"><Btn danger onClick={() => setOpen(true)}>Delete my account…</Btn></div>
      ) : (
        <form className="mt-4 max-w-xl" onSubmit={async (e) => {
          e.preventDefault();
          try {
            await deleteAccount({ password: f.password, code: f.code || undefined });
            onDone();
          } catch (err) {
            if (needsReauth(err)) setReauth(true);
            a.setMsg({ text: errText(err), error: true });
          }
        }}>
          <p className="m-0 mb-4 text-[16px]"><strong style={{ color: RED }}>Are you sure?</strong> Your account, profile and everything in it are deleted for good.</p>
          {u.has_password && <Field label="Password" type="password" autoComplete="current-password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />}
          {u.two_factor && <Field label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />}
          <Field label="Type DELETE to confirm" required value={f.typed} onChange={(e) => setF({ ...f, typed: e.target.value })} />
          {f.typed.trim().toUpperCase() === "DELETE" ? <Submit busy={a.busy} danger>Delete my account</Submit> : <span className="font-shelf-mono text-[12px] uppercase" style={{ color: SOFT }}>Type DELETE to continue</span>}
          <Note text={a.msg?.text ?? null} error={a.msg?.error} />
          {reauth && <Reauth u={u} onDone={() => setReauth(false)} />}
        </form>
      )}
    </section>
  );
}
