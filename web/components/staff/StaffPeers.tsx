"use client";
// web/components/staff/StaffPeers.tsx — AA-1390 (root ADR 0025 decision 6): the one read of what waits for the person
// in CIS and Booking (GET /staff/bff/today/peers), shared by Today and the Apps menu. It is made once per console load,
// by whichever needs it first, and again only on Refresh or Retry; never polled. A page outside the provider has no peers.
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { TODAY_PEERS_PATH, todayPeersAnswer, type PeerHosts, type PeersRead } from "@/lib/peerRows";
import { staffSend } from "@/lib/staffClient";

export interface StaffPeersValue {
  read: PeersRead;
  hosts: PeerHosts;
  /** Reads once per console load: a later call changes nothing. */
  ask: () => void;
  /** Reads again; the last answer stays on screen meanwhile. */
  reload: () => void;
}

/** Exported for the kit gallery, which fills it with demo counts. */
export const StaffPeersContext = createContext<StaffPeersValue | null>(null);

export function useStaffPeers(): StaffPeersValue | null {
  return useContext(StaffPeersContext);
}

const FIRST: PeersRead = { data: null, isError: false, isFetching: false };

export function StaffPeers({ hosts, children }: { hosts: PeerHosts; children: ReactNode }) {
  const [read, setRead] = useState<PeersRead>(FIRST);
  const asked = useRef(false);
  const busy = useRef(false);

  const reload = useCallback(() => {
    if (busy.current) return;
    asked.current = true;
    busy.current = true;
    setRead((old) => ({ ...old, isFetching: true }));
    void staffSend<unknown>("GET", TODAY_PEERS_PATH).then((res) => {
      busy.current = false;
      const data = res.ok ? todayPeersAnswer(res.data) : null;
      setRead((old) => ({ data: data ?? old.data, isError: data === null, isFetching: false }));
    });
  }, []);
  const ask = useCallback(() => {
    if (!asked.current) reload();
  }, [reload]);

  const value = useMemo(() => ({ read, hosts, ask, reload }), [read, hosts, ask, reload]);
  return <StaffPeersContext.Provider value={value}>{children}</StaffPeersContext.Provider>;
}
