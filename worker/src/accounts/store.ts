/** Accounts in D1 (migrations/0001_accounts.sql): users, sessions, one-time email links, 2FA recovery codes, outside sign-ins, audit. */

export interface User {
  id: string;
  email: string;
  username: string;
  password_hash: string;               // "" for an account made with Google and no password yet
  email_verified_at: number | null;
  totp_secret: Uint8Array | null;
  totp_pending: Uint8Array | null;
  totp_last_step: number | null;
  created_at: number;
  password_changed_at: number;
  username_chosen: number;
}

export interface Session {
  token_hash: string;
  user_id: string;
  created_at: number;
  last_seen: number;
  expires_at: number;
  reauth_at: number;
  client_label: string | null;
}

export type EmailPurpose = "verify" | "reset";

const now = () => Date.now() / 1000;
const bytes = (v: unknown): Uint8Array | null => (v == null ? null : v instanceof Uint8Array ? v : new Uint8Array(v as ArrayBuffer | number[]));

function toUser(r: Record<string, unknown> | null): User | null {
  if (!r) return null;
  return { ...(r as unknown as User), totp_secret: bytes(r.totp_secret), totp_pending: bytes(r.totp_pending) };
}

export const has2fa = (u: User) => u.totp_secret !== null;

export class AccountStore {
  constructor(private readonly db: D1Database) {}

  // -- users ------------------------------------------------------------------------------------
  async createUser(email: string, username: string, passwordHash: string, chosen = true): Promise<User> {
    const id = crypto.randomUUID().replace(/-/g, "");
    const t = now();
    await this.db.prepare("INSERT INTO users (id, email, username, password_hash, created_at, password_changed_at, username_chosen) "
      + "VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, email, username, passwordHash, t, t, chosen ? 1 : 0).run();
    return (await this.user(id))!;
  }

  async user(id: string): Promise<User | null> {
    return toUser(await this.db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first());
  }

  /** By email or username (both stored lower-cased). */
  async userByLogin(login: string): Promise<User | null> {
    return toUser(await this.db.prepare("SELECT * FROM users WHERE email = ?1 OR username = ?1").bind(login).first());
  }

  async taken(email: string, username: string): Promise<{ email: boolean; username: boolean }> {
    const [e, u] = await this.db.batch([
      this.db.prepare("SELECT 1 FROM users WHERE email = ?").bind(email),
      this.db.prepare("SELECT 1 FROM users WHERE username = ?").bind(username),
    ]);
    return { email: (e!.results?.length ?? 0) > 0, username: (u!.results?.length ?? 0) > 0 };
  }

  /** False if someone else has it (the UNIQUE constraint decides, so two people can't race to it). */
  async setUsername(userId: string, username: string): Promise<boolean> {
    try {
      await this.db.prepare("UPDATE users SET username = ?, username_chosen = 1 WHERE id = ?").bind(username, userId).run();
      return true;
    } catch (e) {
      if (String(e).includes("UNIQUE")) return false;
      throw e;
    }
  }

  async setPassword(userId: string, hash: string): Promise<void> {
    await this.db.prepare("UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?").bind(hash, now(), userId).run();
  }

  async rehash(userId: string, hash: string): Promise<void> {
    await this.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(hash, userId).run();
  }

  async markVerified(userId: string): Promise<void> {
    await this.db.prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?").bind(now(), userId).run();
  }

  async setTotpPending(userId: string, sealed: Uint8Array): Promise<void> {
    await this.db.prepare("UPDATE users SET totp_pending = ? WHERE id = ?").bind(sealed, userId).run();
  }

  async enableTotp(userId: string, sealed: Uint8Array, lastStep: number, recoveryMacs: string[]): Promise<void> {
    await this.db.batch([
      this.db.prepare("UPDATE users SET totp_secret = ?, totp_pending = NULL, totp_last_step = ? WHERE id = ?").bind(sealed, lastStep, userId),
      this.db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(userId),
      ...recoveryMacs.map((m) => this.db.prepare("INSERT INTO recovery_codes (user_id, code_mac) VALUES (?, ?)").bind(userId, m)),
    ]);
  }

  /** Remember the newest code step used, so a code can't be replayed. False if it was already used. */
  async useTotpStep(userId: string, step: number): Promise<boolean> {
    const r = await this.db.prepare("UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)")
      .bind(step, userId, step).run();
    return r.meta.changes === 1;
  }

  async disableTotp(userId: string): Promise<void> {
    await this.db.batch([
      this.db.prepare("UPDATE users SET totp_secret = NULL, totp_pending = NULL, totp_last_step = NULL WHERE id = ?").bind(userId),
      this.db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(userId),
    ]);
  }

  // -- sessions ---------------------------------------------------------------------------------
  async addSession(tokenHash: string, userId: string, lifetimeS: number, clientLabel: string | null): Promise<void> {
    const t = now();
    await this.db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, last_seen, expires_at, reauth_at, client_label) "
      + "VALUES (?, ?, ?, ?, ?, ?, ?)").bind(tokenHash, userId, t, t, t + lifetimeS, t, clientLabel).run();
  }

  async session(tokenHash: string): Promise<Session | null> {
    return this.db.prepare("SELECT * FROM sessions WHERE token_hash = ?").bind(tokenHash).first<Session>();
  }

  async touch(tokenHash: string, reauth = false): Promise<void> {
    const t = now();
    await (reauth
      ? this.db.prepare("UPDATE sessions SET last_seen = ?1, reauth_at = ?1 WHERE token_hash = ?2").bind(t, tokenHash)
      : this.db.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").bind(t, tokenHash)).run();
  }

  async endSession(tokenHash: string): Promise<void> {
    await this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
  }

  /** Every session of a user, except `keep` (the one making the change). */
  async endSessions(userId: string, keep: string | null = null): Promise<void> {
    await this.db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash IS NOT ?").bind(userId, keep).run();
  }

  async sessionsOf(userId: string): Promise<Session[]> {
    return (await this.db.prepare("SELECT * FROM sessions WHERE user_id = ? ORDER BY last_seen DESC").bind(userId).all<Session>()).results;
  }

  // -- one-time email links ---------------------------------------------------------------------
  /** One live link per purpose: a new email cancels the older one. */
  async addEmailToken(tokenHash: string, userId: string, purpose: EmailPurpose, lifetimeS: number): Promise<void> {
    await this.db.batch([
      this.db.prepare("DELETE FROM email_tokens WHERE user_id = ? AND purpose = ?").bind(userId, purpose),
      this.db.prepare("INSERT INTO email_tokens (token_hash, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)")
        .bind(tokenHash, userId, purpose, now() + lifetimeS),
    ]);
  }

  /** The user id behind a live link, without using it up. */
  async peekEmailToken(tokenHash: string, purpose: EmailPurpose): Promise<string | null> {
    return this.db.prepare("SELECT user_id FROM email_tokens WHERE token_hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?")
      .bind(tokenHash, purpose, now()).first<string>("user_id");
  }

  /** Use a link up; the user id if it was live. One statement, so two requests can't both use it. */
  async useEmailToken(tokenHash: string, purpose: EmailPurpose): Promise<string | null> {
    return this.db.prepare("UPDATE email_tokens SET used_at = ?1 WHERE token_hash = ?2 AND purpose = ?3 AND used_at IS NULL "
      + "AND expires_at > ?1 RETURNING user_id").bind(now(), tokenHash, purpose).first<string>("user_id");
  }

  // -- recovery codes ---------------------------------------------------------------------------
  async replaceRecoveryCodes(userId: string, macs: string[]): Promise<void> {
    await this.db.batch([
      this.db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").bind(userId),
      ...macs.map((m) => this.db.prepare("INSERT INTO recovery_codes (user_id, code_mac) VALUES (?, ?)").bind(userId, m)),
    ]);
  }

  async useRecoveryCode(userId: string, mac: string): Promise<boolean> {
    const r = await this.db.prepare("UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_mac = ? AND used_at IS NULL")
      .bind(now(), userId, mac).run();
    return r.meta.changes === 1;
  }

  async recoveryLeft(userId: string): Promise<number> {
    return (await this.db.prepare("SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL").bind(userId).first<number>("n")) ?? 0;
  }

  // -- outside sign-ins -------------------------------------------------------------------------
  async identityUser(provider: string, subject: string): Promise<string | null> {
    return this.db.prepare("SELECT user_id FROM identities WHERE provider = ? AND subject = ?").bind(provider, subject).first<string>("user_id");
  }

  async linkIdentity(provider: string, subject: string, userId: string): Promise<void> {
    await this.db.prepare("INSERT INTO identities (provider, subject, user_id, linked_at) VALUES (?, ?, ?, ?)")
      .bind(provider, subject, userId, now()).run();
  }

  async unlinkIdentity(provider: string, userId: string): Promise<boolean> {
    return (await this.db.prepare("DELETE FROM identities WHERE provider = ? AND user_id = ?").bind(provider, userId).run()).meta.changes > 0;
  }

  async providersOf(userId: string): Promise<string[]> {
    return (await this.db.prepare("SELECT provider FROM identities WHERE user_id = ?").bind(userId).all<{ provider: string }>()).results
      .map((r) => r.provider);
  }

  // -- audit ------------------------------------------------------------------------------------
  async audit(userId: string | null, event: string, ipPrefix: string | null): Promise<void> {
    await this.db.prepare("INSERT INTO audit (user_id, event, at, ip_prefix) VALUES (?, ?, ?, ?)").bind(userId, event, now(), ipPrefix).run();
  }

  async auditOf(userId: string, limit = 20): Promise<{ event: string; at: number; ip: string | null }[]> {
    return (await this.db.prepare("SELECT event, at, ip_prefix AS ip FROM audit WHERE user_id = ? ORDER BY at DESC, id DESC LIMIT ?")
      .bind(userId, limit).all<{ event: string; at: number; ip: string | null }>()).results;
  }
}
