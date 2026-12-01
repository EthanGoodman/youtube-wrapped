import { deleteHistory } from "./history";

/**
 * "Delete my account": every history file in R2, the profile picture, then the user row. Deleting the
 * row removes everything else tied to it in D1 (sessions, profile, friends, imports, summaries, Steam
 * link) through ON DELETE CASCADE. R2 goes first, so a failure part-way leaves the account in place to
 * retry rather than orphaned files nobody can delete.
 */
export async function deleteUserData(env: Env, userId: string): Promise<{ files: number }> {
  let files = await deleteHistory(env.FILES, userId);
  const profile = await env.DB.prepare("SELECT avatar FROM profiles WHERE user_id = ?").bind(userId).first<{ avatar: string | null }>();
  if (profile?.avatar && /^[A-Za-z0-9_-]{30,60}\.webp$/.test(profile.avatar)) {
    await env.FILES.delete(`avatars/${profile.avatar}`);
    files += 1;
  }
  await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId).run();
  return { files };
}
