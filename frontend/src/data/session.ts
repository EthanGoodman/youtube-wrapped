/**
 * Signing in and out. Signing out (or in as someone else) also forgets the stats this browser built and kept,
 * so the next person on a shared computer never sees them.
 */
import { sendJson } from "./http";

async function forgetLocalStats(): Promise<void> {
  if (!__ON_WORKER__) return;
  const { ask } = await import("../engine/client");
  await ask({ kind: "forget", app: null });
}

export async function logIn<T>(body: { login: string; password: string; code?: string; recovery_code?: string }): Promise<T> {
  const res = await sendJson<T>("POST", "/api/account/login", body);
  await forgetLocalStats();
  return res;
}

export async function logOut(): Promise<void> {
  await sendJson("POST", "/api/account/logout");
  await forgetLocalStats();
}

export async function logOutEverywhere(): Promise<void> {
  await sendJson("POST", "/api/account/logout-everywhere");
  await forgetLocalStats();
}

export async function deleteAccount(body: { password: string; code?: string }): Promise<void> {
  await sendJson("POST", "/api/account/delete", body);
  await forgetLocalStats();
}
