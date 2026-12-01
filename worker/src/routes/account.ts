/**
 * /api/account — sign up, confirm email, log in (password + 2FA), sessions, password reset and change,
 * 2FA setup, delete account, Continue with Google. Port of the Python app's accounts/api.py, same behaviour:
 * - No account enumeration: login fails with one message whatever was wrong; forgot-password and resend
 *   answer the same either way; signing up with a taken email answers like a new signup and emails the real
 *   owner instead; unknown accounts still spend the time of a password check.
 * - Rate limits per address and per account name (accounts/limits.ts); 429 with Retry-After.
 * - Every write needs the CSRF token; sensitive changes need the password typed in the last 15 minutes.
 */
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { AccountStore, has2fa, type Session, type User } from "../accounts/store";
import { Keys, newToken, tokenHash } from "../accounts/crypto";
import * as google from "../accounts/google";
import { limits } from "../accounts/limits";
import { emails, send } from "../accounts/mail";
import { checkNewPassword, hashPassword, needsRehash, PasswordRejected, verifyPassword } from "../accounts/passwords";
import { checkCsrf, clearSessionCookies, clientIp, cookieNames, currentSession, ensureCsrf, ipPrefix, needsRecentLogin, startSession }
  from "../accounts/session";
import { cleanRecovery, newRecoveryCodes, newSecret, provisioningUri, verifyCode } from "../accounts/totp";
import { qrSvg } from "../accounts/qr";
import { ApiError, badRequest, unauthorized } from "../errors";
import { jsonBody } from "../middleware";
import type { AppEnv } from "../types";
import { deleteUserData } from "../users";

const VERIFY_TTL_S = 24 * 3600;
const RESET_TTL_S = 30 * 60;
export const EMAIL = /^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$/;
export const USERNAME = /^[a-z0-9](?:[a-z0-9_.]{1,28}[a-z0-9])$/;
export const RESERVED = new Set([
  "admin", "administrator", "root", "support", "help", "api", "app", "www", "mail", "settings", "account",
  "accounts", "login", "logout", "signup", "register", "me", "profile", "profiles", "u", "user", "users",
  "about", "privacy", "terms", "security", "staff", "official", "moderator", "mod", "system", "null",
  "undefined", "mymediashelf", "my.media.shelf", "shelf", "explore", "search", "friends", "followers",
]);
const LOGIN_FAILED = "Wrong email, username or password.";

const password = z.string().max(1024);
const code = z.string().max(20).nullish();
const Signup = z.object({ email: z.string().max(254), username: z.string().max(30), password });
const Login = z.object({ login: z.string().max(254), password, code, recovery_code: z.string().max(40).nullish() });
const Token = z.object({ token: z.string().max(200) });
const Email = z.object({ email: z.string().max(254) });
const Reset = z.object({ token: z.string().max(200), password });
const Password = z.object({ password: password.default(""), code });
const ChangePassword = z.object({ current_password: password.nullish(), new_password: password });
const Username = z.object({ username: z.string().max(30) });
const Code = z.object({ code: z.string().max(20) });

const normEmail = (e: string) => (e ?? "").trim().toLowerCase();

export function checkUsername(raw: string): string {
  const name = raw.trim().toLowerCase();
  if (!USERNAME.test(name) || name.includes("..")) throw new ApiError(422, "bad_username", "Usernames are 3 to 30 letters, numbers, dots or underscores.");
  if (RESERVED.has(name)) throw new ApiError(409, "username_taken", "That username is taken.");
  return name;
}

async function checkPassword(pw: string, opts: { has2fa?: boolean; context?: string[] }): Promise<void> {
  try {
    await checkNewPassword(pw, opts);
  } catch (e) {
    if (e instanceof PasswordRejected) throw new ApiError(422, "weak_password", e.message);
    throw e;
  }
}

type Ctx = Context<AppEnv>;
const store = (c: Ctx) => new AccountStore(c.env.DB);
const where = (c: Ctx) => ipPrefix(clientIp(c));
const keys = (c: Ctx) => Keys.from(c.env.ACCOUNTS_KEY);

async function userView(c: Ctx, user: User) {
  const s = store(c);
  return {
    id: user.id, email: user.email, username: user.username,
    email_verified: user.email_verified_at !== null,
    has_password: Boolean(user.password_hash), two_factor: has2fa(user),
    recovery_codes_left: has2fa(user) ? await s.recoveryLeft(user.id) : 0,
    google: (await s.providersOf(user.id)).includes("google"),
    needs_username: !user.username_chosen,
  };
}

async function signedIn(c: Ctx): Promise<{ session: Session; user: User }> {
  const found = await currentSession(c);
  if (!found) throw unauthorized();
  return found;
}

/** Signed in + the CSRF token + not hammering settings. */
async function writer(c: Ctx): Promise<{ session: Session; user: User }> {
  checkCsrf(c);
  const found = await signedIn(c);
  await limits.hit(c.env, "account_write", found.session.token_hash);
  return found;
}

async function sendVerify(c: Ctx, user: User): Promise<void> {
  const token = newToken();
  await store(c).addEmailToken(await tokenHash(token), user.id, "verify", VERIFY_TTL_S);
  send(c, emails.verify(c.env, user, token));
}

/** The 2FA code or a recovery code; true when it checks out (and uses it up). */
async function secondFactor(c: Ctx, user: User, totpCode?: string | null, recovery?: string | null): Promise<boolean> {
  const s = store(c);
  if (totpCode && user.totp_secret) {
    const secret = await (await keys(c)).open(user.totp_secret, user.id);
    const step = await verifyCode(secret, totpCode, user.totp_last_step);
    return step !== null && await s.useTotpStep(user.id, step);
  }
  if (recovery) {
    const ok = await s.useRecoveryCode(user.id, await (await keys(c)).mac(cleanRecovery(recovery)));
    if (ok) {
      await s.audit(user.id, "recovery_code_used", null);
      send(c, emails.notice(c.env, user, "A recovery code was used to sign in"));
    }
    return ok;
  }
  return false;
}

export const account = new Hono<AppEnv>()
  /** Who's signed in (or null), and a CSRF token for the next form. */
  .get("/me", async (c) => {
    const found = await currentSession(c);
    ensureCsrf(c);
    return c.json({ user: found ? await userView(c, found.user) : null, google_available: google.configured(c.env) });
  })

  .post("/signup", async (c) => {
    checkCsrf(c);
    await limits.hit(c.env, "signup_ip", clientIp(c));
    const body = await jsonBody(c, Signup);
    const email = normEmail(body.email);
    const username = body.username.trim().toLowerCase();
    if (!EMAIL.test(email)) throw new ApiError(422, "bad_email", "That doesn't look like an email address.");
    checkUsername(username);
    await checkPassword(body.password, { context: [email, username] });
    const s = store(c);
    const taken = await s.taken(email, username);
    if (taken.username) throw new ApiError(409, "username_taken", "That username is taken.");   // usernames are public anyway
    const done = { detail: "Check your email to confirm your address, then log in." };
    if (taken.email) {
      // answer exactly like a new signup; tell the real owner instead
      const existing = await s.userByLogin(email);
      hashPassword(body.password);                                   // same time as a real signup
      if (existing) send(c, emails.alreadyRegistered(c.env, email, existing.username));
      return c.json(done, 202);
    }
    let user: User;
    try {
      user = await s.createUser(email, username, hashPassword(body.password));
    } catch (e) {
      if (String(e).includes("UNIQUE")) throw new ApiError(409, "username_taken", "That username is taken.");   // lost a race
      throw e;
    }
    await s.audit(user.id, "signup", where(c));
    await sendVerify(c, user);
    return c.json(done, 202);
  })

  .post("/verify", async (c) => {
    await limits.hit(c.env, "verify_ip", clientIp(c));
    const body = await jsonBody(c, Token);
    const s = store(c);
    const uid = await s.useEmailToken(await tokenHash(body.token), "verify");
    if (!uid) throw badRequest("bad_link", "That link is invalid or expired. Log in to get a new one.");
    await s.markVerified(uid);
    await s.audit(uid, "email_verified", where(c));
    return c.json({ detail: "Email confirmed. You can log in." });
  })

  .post("/verify/resend", async (c) => {
    checkCsrf(c);
    await limits.hit(c.env, "forgot_ip", clientIp(c));
    const email = normEmail((await jsonBody(c, Email)).email);
    if (!await limits.refused(c.env, "forgot_who", email)) {
      const user = await store(c).userByLogin(email);
      if (user && user.email === email && user.email_verified_at === null) await sendVerify(c, user);
    }
    return c.json({ detail: "If that account needs confirming, we've sent a new link." }, 202);
  })

  .post("/login", async (c) => {
    checkCsrf(c);
    const body = await jsonBody(c, Login);
    const ip = clientIp(c);
    const who = normEmail(body.login);
    await limits.hit(c.env, "login_ip", ip);
    await limits.check(c.env, "login_who", who);                    // counted whether or not the account exists
    const s = store(c);
    const user = who ? await s.userByLogin(who) : null;
    if (!user || !verifyPassword(user.password_hash || null, body.password)) {
      await limits.refused(c.env, "login_who", who);
      await s.audit(user?.id ?? null, "login_failed", ipPrefix(ip));  // the same write either way: no timing tell
      throw new ApiError(401, "login_failed", LOGIN_FAILED);
    }
    if (has2fa(user)) {
      if (!body.code && !body.recovery_code) {
        return c.json({ error: "two_factor_required", two_factor: true, detail: "Enter the 6-digit code from your authenticator app." }, 401);
      }
      await limits.hit(c.env, "totp_who", user.id);
      if (!await secondFactor(c, user, body.code, body.recovery_code)) {
        await s.audit(user.id, "2fa_failed", ipPrefix(ip));
        return c.json({ error: "two_factor_failed", two_factor: true, detail: "That code didn't work. Try the newest one." }, 401);
      }
      await limits.reset(c.env, "totp_who", user.id);
    }
    await limits.reset(c.env, "login_who", who);
    if (needsRehash(user.password_hash)) await s.rehash(user.id, hashPassword(body.password));
    await startSession(c, user, "password");
    return c.json({ user: await userView(c, user) });
  })

  .post("/logout", async (c) => {
    checkCsrf(c);
    const raw = getCookie(c, cookieNames(c).session);
    if (raw) await store(c).endSession(await tokenHash(raw));
    clearSessionCookies(c);
    return c.json({ detail: "Signed out." });
  })

  .post("/logout-everywhere", async (c) => {
    const { user } = await writer(c);
    const s = store(c);
    await s.endSessions(user.id);
    await s.audit(user.id, "logout_everywhere", null);
    clearSessionCookies(c);
    return c.json({ detail: "Signed out on every device." });
  })

  .get("/sessions", async (c) => {
    const { session, user } = await signedIn(c);
    return c.json((await store(c).sessionsOf(user.id)).map((x) => ({
      current: x.token_hash === session.token_hash, created_at: x.created_at, last_seen: x.last_seen, device: x.client_label,
    })));
  })

  .get("/activity", async (c) => {
    const { user } = await signedIn(c);
    return c.json(await store(c).auditOf(user.id));
  })

  .post("/forgot", async (c) => {
    checkCsrf(c);
    await limits.hit(c.env, "forgot_ip", clientIp(c));
    const email = normEmail((await jsonBody(c, Email)).email);
    if (!await limits.refused(c.env, "forgot_who", email)) {
      const s = store(c);
      const user = await s.userByLogin(email);
      if (user && user.email === email) {
        const token = newToken();
        await s.addEmailToken(await tokenHash(token), user.id, "reset", RESET_TTL_S);
        send(c, emails.reset(c.env, user, token));
        await s.audit(user.id, "reset_requested", where(c));
      } else {
        await s.audit(null, "reset_requested", where(c));          // same write, same time
      }
    }
    return c.json({ detail: "If there's an account with that email, we've sent a reset link." }, 202);
  })

  .post("/reset", async (c) => {
    checkCsrf(c);
    await limits.hit(c.env, "reset_ip", clientIp(c));
    const body = await jsonBody(c, Reset);
    const s = store(c);
    const h = await tokenHash(body.token);
    const uid = await s.peekEmailToken(h, "reset");
    const user = uid ? await s.user(uid) : null;
    const invalid = () => badRequest("bad_link", "That link is invalid or expired. Ask for a new one.");
    if (!user) throw invalid();
    await checkPassword(body.password, { has2fa: has2fa(user), context: [user.email, user.username] });
    if (await s.useEmailToken(h, "reset") !== user.id) throw invalid();   // single use, even if two requests race
    await s.setPassword(user.id, hashPassword(body.password));
    await s.markVerified(user.id);                                   // they proved they read the inbox
    await s.endSessions(user.id);
    await s.audit(user.id, "password_reset", where(c));
    send(c, emails.notice(c.env, user, "Your password was reset"));
    clearSessionCookies(c);
    return c.json({ detail: "Password changed. Log in with the new one." });
  })

  .post("/username", async (c) => {
    const { user } = await writer(c);
    const name = checkUsername((await jsonBody(c, Username)).username);
    const s = store(c);
    if (name === user.username) {
      await s.setUsername(user.id, name);                             // keeping the suggested one counts as choosing it
    } else {
      if (!await s.setUsername(user.id, name)) throw new ApiError(409, "username_taken", "That username is taken.");
      await s.audit(user.id, "username_changed", where(c));
    }
    return c.json({ username: name });
  })

  .post("/reauth", async (c) => {
    const { session, user } = await writer(c);
    await limits.hit(c.env, "reauth_who", user.id);
    const body = await jsonBody(c, Password);
    if (!verifyPassword(user.password_hash || null, body.password)) throw new ApiError(401, "wrong_password", "That password isn't right.");
    if (has2fa(user) && !await secondFactor(c, user, body.code, null)) {
      throw new ApiError(401, "two_factor_failed", "Enter the current code from your authenticator app.");
    }
    await store(c).touch(session.token_hash, true);
    await limits.reset(c.env, "reauth_who", user.id);
    return c.json({ detail: "Confirmed." });
  })

  .post("/password", async (c) => {
    const { session, user } = await writer(c);
    const body = await jsonBody(c, ChangePassword);
    if (user.password_hash) {
      await limits.hit(c.env, "reauth_who", user.id);
      if (!verifyPassword(user.password_hash, body.current_password ?? "")) {
        throw new ApiError(401, "wrong_password", "Your current password isn't right.");
      }
    } else {
      needsRecentLogin(session);                                      // a Google-only account adding a password
    }
    await checkPassword(body.new_password, { has2fa: has2fa(user), context: [user.email, user.username] });
    const s = store(c);
    await s.setPassword(user.id, hashPassword(body.new_password));
    await s.endSessions(user.id, session.token_hash);                // everywhere else signs out
    await s.touch(session.token_hash, true);
    await s.audit(user.id, "password_changed", where(c));
    send(c, emails.notice(c.env, user, "Your password was changed"));
    return c.json({ detail: "Password changed. Other devices were signed out." });
  })

  .post("/2fa/setup", async (c) => {
    const { session, user } = await writer(c);
    needsRecentLogin(session);
    if (has2fa(user)) throw new ApiError(409, "two_factor_on", "Two-factor sign-in is already on.");
    const secret = newSecret();
    await store(c).setTotpPending(user.id, await (await keys(c)).seal(secret, user.id));
    const uri = provisioningUri(secret, user.email);
    return c.json({ secret, uri, qr_svg: qrSvg(uri) });
  })

  .post("/2fa/enable", async (c) => {
    const { session, user } = await writer(c);
    needsRecentLogin(session);
    if (has2fa(user) || !user.totp_pending) throw new ApiError(409, "setup_first", "Start two-factor setup first.");
    await limits.hit(c.env, "totp_who", user.id);
    const k = await keys(c);
    const secret = await k.open(user.totp_pending, user.id);
    const step = await verifyCode(secret, (await jsonBody(c, Code)).code, null);
    if (step === null) throw new ApiError(422, "bad_code", "That code didn't match. Check your phone's time and try the newest code.");
    const codes = newRecoveryCodes();
    await store(c).enableTotp(user.id, await k.seal(secret, user.id), step, await Promise.all(codes.map((x) => k.mac(cleanRecovery(x)))));
    await store(c).audit(user.id, "2fa_enabled", where(c));
    send(c, emails.notice(c.env, user, "Two-factor sign-in was turned on"));
    return c.json({ recovery_codes: codes });
  })

  .post("/2fa/disable", async (c) => {
    const { session, user } = await writer(c);
    await limits.hit(c.env, "reauth_who", user.id);
    if (!has2fa(user)) throw new ApiError(409, "two_factor_off", "Two-factor sign-in is already off.");
    const body = await jsonBody(c, Password);
    if (!user.password_hash) needsRecentLogin(session);
    else if (!verifyPassword(user.password_hash, body.password)) throw new ApiError(401, "wrong_password", "That password isn't right.");
    if (!await secondFactor(c, user, body.code, null)) throw new ApiError(401, "two_factor_failed", "Enter the current code from your authenticator app.");
    await store(c).disableTotp(user.id);
    await store(c).audit(user.id, "2fa_disabled", where(c));
    send(c, emails.notice(c.env, user, "Two-factor sign-in was turned off"));
    return c.json({ detail: "Two-factor sign-in is off." });
  })

  .post("/2fa/recovery-codes", async (c) => {
    const { session, user } = await writer(c);
    needsRecentLogin(session);
    if (!has2fa(user)) throw new ApiError(409, "two_factor_off", "Turn on two-factor sign-in first.");
    const k = await keys(c);
    const codes = newRecoveryCodes();
    await store(c).replaceRecoveryCodes(user.id, await Promise.all(codes.map((x) => k.mac(cleanRecovery(x)))));
    await store(c).audit(user.id, "recovery_codes_replaced", where(c));
    return c.json({ recovery_codes: codes });
  })

  .post("/delete", async (c) => {
    const { session, user } = await writer(c);
    needsRecentLogin(session);
    await limits.hit(c.env, "reauth_who", user.id);
    const body = await jsonBody(c, Password);
    if (user.password_hash && !verifyPassword(user.password_hash, body.password)) throw new ApiError(401, "wrong_password", "That password isn't right.");
    if (has2fa(user) && !await secondFactor(c, user, body.code, null)) {
      throw new ApiError(401, "two_factor_failed", "Enter the current code from your authenticator app.");
    }
    await store(c).audit(user.id, "account_deleted", where(c));
    send(c, emails.deleted(user.email));
    await deleteUserData(c.env, user.id);
    clearSessionCookies(c);
    return c.json({ detail: "Your account is deleted." });
  })

  // -- Continue with Google -----------------------------------------------------------------------
  .get("/google/start", async (c) => {
    // start on the site's own address, so the cookie lives where Google sends the browser back
    const site = new URL(c.env.SITE_URL);
    const link = c.req.query("link") === "1";
    if (new URL(c.req.url).origin !== site.origin) return c.redirect(`${site.origin}/api/account/google/start${link ? "?link=1" : ""}`, 303);
    let linkUser: string | null = null;
    if (link) {
      const { session, user } = await signedIn(c);
      needsRecentLogin(session);
      linkUser = user.id;
    }
    await limits.hit(c.env, "login_ip", clientIp(c));
    if (!google.configured(c.env)) throw new ApiError(404, "google_off", "Google sign-in isn't set up on this server.");
    const { url, cookie } = await google.start(c.env, await keys(c), linkUser);
    setCookie(c, cookieNames(c).google, cookie, { path: "/", maxAge: google.STATE_TTL_S, httpOnly: true,
      secure: new URL(c.req.url).protocol === "https:", sameSite: "Lax" });
    return c.redirect(url, 303);
  })

  .get("/google/callback", async (c) => {
    const back = (where: string, message?: string) => {
      deleteCookie(c, cookieNames(c).google, { path: "/", secure: new URL(c.req.url).protocol === "https:" });
      return c.redirect(where + (message ? `?msg=${encodeURIComponent(message)}` : ""), 303);
    };
    let result: { identity: google.Identity; linkUser: string | null };
    try {
      result = await google.finish(c.env, await keys(c), c.req.query("code"), c.req.query("state"), getCookie(c, cookieNames(c).google));
    } catch (e) {
      if (e instanceof google.GoogleError) return back("/login", e.message);
      throw e;
    }
    const { identity, linkUser } = result;
    const s = store(c);
    const owner = await s.identityUser("google", identity.sub);
    if (linkUser) {                                                      // connecting Google from settings
      if (owner && owner !== linkUser) return back("/account", "That Google account is already connected to another account.");
      if (!owner) {
        await s.linkIdentity("google", identity.sub, linkUser);
        const user = await s.user(linkUser);
        if (user) {
          await s.audit(user.id, "google_linked", where(c));
          send(c, emails.notice(c.env, user, "A Google account was connected"));
        }
      }
      return back("/account", "Google is connected.");
    }
    let user = owner ? await s.user(owner) : null;
    if (!user) {
      if (await s.userByLogin(identity.email)) {
        // never attach to an existing account by email alone: that would let whoever controls a matching
        // Google address into someone else's account
        return back("/login", "There's already an account with that email. Log in with your password, then connect Google in your account settings.");
      }
      user = await s.createUser(identity.email, await freeUsername(s, identity.email), "", false);
      await s.markVerified(user.id);
      await s.linkIdentity("google", identity.sub, user.id);
      await s.audit(user.id, "signup:google", where(c));
    }
    await startSession(c, user, "google");                               // a new session counts as a fresh sign-in
    return back(user.username_chosen ? "/" : "/welcome");                 // new Google accounts pick a username first
  })

  .post("/google/unlink", async (c) => {
    const { session, user } = await writer(c);
    needsRecentLogin(session);
    if (!user.password_hash) throw new ApiError(409, "needs_password", "Add a password first, or you'd have no way to sign in.");
    const s = store(c);
    if (!await s.unlinkIdentity("google", user.id)) throw new ApiError(404, "not_connected", "Google isn't connected.");
    await s.audit(user.id, "google_unlinked", where(c));
    send(c, emails.notice(c.env, user, "Google was disconnected"));
    return c.json({ detail: "Google is disconnected." });
  });

/** A starting username for a Google sign-up (they can change it): the email's name, cleaned. */
async function freeUsername(s: AccountStore, email: string): Promise<string> {
  let base = email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9_.]/g, "").replace(/^[._]+|[._]+$/g, "").slice(0, 20) || "reader";
  if (base.length < 3) base = (base + "reader").slice(0, 20);
  for (let i = 0; i < 1000; i++) {
    const name = i === 0 ? base : `${base}${i}`;
    if (!RESERVED.has(name) && USERNAME.test(name) && !name.includes("..") && !(await s.taken("", name)).username) return name;
  }
  return `user${newToken().slice(0, 8).toLowerCase().replace(/[^a-z0-9]/g, "0")}`;
}
