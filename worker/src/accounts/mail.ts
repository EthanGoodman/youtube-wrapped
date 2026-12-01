/**
 * Account emails (confirm your address, reset your password, security notices), sent through Cloudflare's
 * Email Service binding (wrangler.toml [[send_email]] EMAIL) from MAIL_FROM. Locally, Wrangler simulates
 * the binding and prints each email (with its link) in the terminal instead of sending it.
 *
 * Emails go out after the answer is sent (waitUntil), so how long a request takes never shows whether an
 * email was sent, and a mail outage never breaks sign-up; failures are logged without the address.
 */
import type { Context } from "hono";
import type { AppEnv } from "../types";
import type { User } from "./store";

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/** Where links in emails point: SITE_URL, never the request's Host header (which a client can choose). */
export const siteUrl = (env: Env): string => env.SITE_URL.replace(/\/+$/, "");

export function send(c: Context<AppEnv>, mail: Mail): void {
  const job = c.env.EMAIL.send({ from: { name: "My Media Shelf", email: c.env.MAIL_FROM }, to: mail.to, subject: mail.subject, text: mail.text })
    .then(() => undefined)
    .catch((e: unknown) => console.error("email not sent", e instanceof Error ? e.name : "unknown"));
  c.executionCtx.waitUntil(job);
}

export const emails = {
  verify: (env: Env, user: User, token: string): Mail => ({
    to: user.email, subject: "Confirm your email for My Media Shelf",
    text: `Hi ${user.username},\n\nConfirm your email:\n${siteUrl(env)}/verify#${token}\n\n`
      + "The link works once, for 24 hours. If you didn't sign up, ignore this email.",
  }),
  reset: (env: Env, user: User, token: string): Mail => ({
    to: user.email, subject: "Reset your My Media Shelf password",
    text: `Hi ${user.username},\n\nChoose a new password:\n${siteUrl(env)}/reset#${token}\n\n`
      + "The link works once, for 30 minutes. If you didn't ask, ignore this email: your password hasn't changed.",
  }),
  alreadyRegistered: (env: Env, email: string, username: string): Mail => ({
    to: email, subject: "Someone tried to sign up with your email",
    text: `Someone tried to create a My Media Shelf account with this email. You already have one (username ${username}).\n`
      + `Log in: ${siteUrl(env)}/login\nForgot your password? ${siteUrl(env)}/forgot`,
  }),
  notice: (env: Env, user: User, what: string): Mail => ({
    to: user.email, subject: `My Media Shelf: ${what}`,
    text: `Hi ${user.username},\n\n${what} on your account just now.\n\nIf that wasn't you, reset your password: ${siteUrl(env)}/forgot`,
  }),
  deleted: (email: string): Mail => ({
    to: email, subject: "Your My Media Shelf account was deleted", text: "Your account and everything in it were deleted.",
  }),
};
