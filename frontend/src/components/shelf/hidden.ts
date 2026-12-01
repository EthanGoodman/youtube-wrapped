/* Apps you've taken off your shelf (ones you'll never add). Saved on your account when you're signed in and the
   server keeps profiles, otherwise in this browser. An app with data always shows, hidden or not. */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getJson, HAS_SOCIAL, sendJson } from "../../api";
import { useMe } from "../../account/AccountPages";

const KEY = "mms-hidden-apps";

function readLocal(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeLocal(apps: string[]) {
  try { localStorage.setItem(KEY, JSON.stringify(apps)); } catch { /* private window: just for now */ }
}

export function useHiddenApps() {
  const me = useMe();
  const signedIn = !!me.data?.user && HAS_SOCIAL;
  const qc = useQueryClient();
  const q = useQuery<{ apps: string[] }>({ queryKey: ["hidden-apps"], queryFn: () => getJson("/api/profile/hidden-apps"), enabled: signedIn });
  const [local, setLocal] = useState<string[]>(readLocal);
  const list = signedIn ? (q.data?.apps ?? []) : local;

  const save = async (apps: string[]) => {
    if (signedIn) {
      qc.setQueryData(["hidden-apps"], { apps });
      try { await sendJson("PUT", "/api/profile/hidden-apps", { apps }); } finally { qc.invalidateQueries({ queryKey: ["hidden-apps"] }); }
    } else {
      writeLocal(apps);
      setLocal(apps);
    }
  };
  return {
    hidden: new Set(list),
    hide: (id: string) => save([...list.filter((x) => x !== id), id]),
    show: (id: string) => save(list.filter((x) => x !== id)),
  };
}
