import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { Conversation, Message } from "../types";
import { useAuth } from "./AuthContext";
import { useSocket } from "./SocketContext";
import {
  DecryptedMessageContent,
  E2eeFileSecret,
  StoredIdentityKeys,
  canonicalPublicKeyString,
  computeGroupSafetyNumber,
  computePairwiseSafetyNumber,
  createAndWrapGroupKeyForMembers,
  decryptMessageEnvelope,
  encryptDirectPayload,
  encryptGroupPayload,
  exportPinProtectedKeyBackup,
  generateIdentityKeyPair,
  getGroupAesKey,
  getStoredIdentityKeys,
  importPinProtectedKeyBackup,
  unwrapGroupKeyPacket,
} from "../utils/e2ee";

interface E2eeContextValue {
  ready: boolean;
  supported: boolean;
  myKeys: StoredIdentityKeys | null;
  fingerprint: string | null;
  hasBackup: boolean;
  needsBackupRestore: boolean;
  cacheVersion: number;
  getCachedMessage: (message: Message) => DecryptedMessageContent | null;
  decryptMessageList: (messages: Message[], conversation?: Conversation) => Promise<void>;
  decryptSingleMessage: (message: Message, conversation?: Conversation) => Promise<DecryptedMessageContent | null>;
  prepareEncryptedMessage: (
    conversation: Conversation,
    payload: { text?: string; files?: E2eeFileSecret[]; replyHint?: string }
  ) => Promise<{ encrypted: boolean; ciphertext?: string }>;
  ensureGroupKeyReady: (conversation: Conversation) => Promise<{ ready: boolean; version: number; reason?: string }>;
  getConversationSecurityInfo: (conversation: Conversation) => Promise<{
    active: boolean;
    safetyNumber: string;
    myFingerprint: string;
    peerFingerprint?: string;
    algorithm: string;
    statusLabel: string;
  }>;
  createPinBackup: (pin: string) => Promise<void>;
  restoreFromPinBackup: (pin: string) => Promise<void>;
  generateFreshDeviceKeys: () => Promise<void>;
}

const E2eeContext = createContext<E2eeContextValue | undefined>(undefined);

export const E2eeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, updateUser } = useAuth();
  const { socket } = useSocket();

  const [ready, setReady] = useState(false);
  const [myKeys, setMyKeys] = useState<StoredIdentityKeys | null>(null);
  const [hasBackup, setHasBackup] = useState(false);
  const [needsBackupRestore, setNeedsBackupRestore] = useState(false);
  const [cacheVersion, setCacheVersion] = useState(0);

  const decryptedCacheRef = useRef<Map<string, DecryptedMessageContent>>(new Map());
  const inflightDecryptsRef = useRef<Set<string>>(new Set());
  const peerKeyLookupCacheRef = useRef<Map<string, string>>(new Map());

  const supported = typeof window !== "undefined" && Boolean(window.crypto?.subtle);

  const syncPublicKeyToServer = useCallback(
    async (keys: StoredIdentityKeys) => {
      try {
        const res = await api.users.updateE2eeKey(
          keys.publicKeyStr,
          navigator.userAgent ? navigator.userAgent.slice(0, 80) : "Web Browser"
        );
        if (res.success && res.user) {
          updateUser(res.user);
        }
      } catch (err) {
        console.warn("E2EE key upload deferred:", err);
      }
    },
    [updateUser]
  );

  // Initialize / verify identity keys whenever authenticated user changes
  useEffect(() => {
    let cancelled = false;
    decryptedCacheRef.current.clear();
    inflightDecryptsRef.current.clear();

    if (!user) {
      setMyKeys(null);
      setReady(false);
      setHasBackup(false);
      setNeedsBackupRestore(false);
      return;
    }

    setHasBackup(Boolean(user.hasE2eeBackup));

    if (!supported) {
      setReady(true);
      return;
    }

    (async () => {
      try {
        const stored = await getStoredIdentityKeys(user.id);
        if (cancelled) return;

        if (stored) {
          setMyKeys(stored);
          setNeedsBackupRestore(false);
          setReady(true);
          if (!user.e2eePublicKey || canonicalPublicKeyString(user.e2eePublicKey) !== stored.publicKeyStr) {
            await syncPublicKeyToServer(stored);
          }
          return;
        }

        // No local key in IndexedDB on this browser/device
        if (user.hasE2eeBackup && user.e2eePublicKey) {
          // Prompt user to unlock with their Recovery PIN instead of overwriting server identity
          setMyKeys(null);
          setNeedsBackupRestore(true);
          setReady(true);
          return;
        }

        const fresh = await generateIdentityKeyPair(user.id, user.e2eeKeyVersion || 1);
        if (cancelled) return;
        setMyKeys(fresh);
        setNeedsBackupRestore(false);
        setReady(true);
        await syncPublicKeyToServer(fresh);
      } catch (err) {
        console.error("E2EE init error:", err);
        if (!cancelled) setReady(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user?.id, supported]);

  // Listen for real-time group key delivery & rotation events
  useEffect(() => {
    if (!socket || !myKeys) return;

    const handleGroupKeyUpdated = async (data: {
      conversationId: string;
      e2eeKeyVersion: number;
      encryptedGroupKey?: string;
    }) => {
      if (!data?.conversationId || !data?.encryptedGroupKey) return;
      const res = await unwrapGroupKeyPacket({
        myKeys,
        conversationId: data.conversationId,
        encryptedGroupKeyJson: data.encryptedGroupKey,
      });
      if (res) {
        // Clear locked messages for this conversation so they re-decrypt immediately
        for (const [k, v] of decryptedCacheRef.current.entries()) {
          if (v.locked) decryptedCacheRef.current.delete(k);
        }
        setCacheVersion((n) => n + 1);
      }
    };

    const handleGroupRotate = () => {
      setCacheVersion((n) => n + 1);
    };

    socket.on("conversation:e2ee-updated", handleGroupKeyUpdated);
    socket.on("conversation:e2ee-rotate", handleGroupRotate);
    return () => {
      socket.off("conversation:e2ee-updated", handleGroupKeyUpdated);
      socket.off("conversation:e2ee-rotate", handleGroupRotate);
    };
  }, [socket, myKeys]);

  const ensureGroupKeyReady = useCallback(
    async (conversation: Conversation): Promise<{ ready: boolean; version: number; reason?: string }> => {
      if (!myKeys || !user) return { ready: false, version: 1, reason: "Device E2EE keys unavailable" };
      if (conversation.type !== "GROUP") return { ready: false, version: 1 };

      const targetVersion = conversation.e2eeKeyVersion || 1;

      // 1. Check local IndexedDB/memory first
      let existingKey = await getGroupAesKey(conversation.id, targetVersion);

      // 2. If not local, unwrap server envelope for my membership if available
      if (!existingKey) {
        const myMembership = conversation.members.find((m) => m.userId === user.id);
        if (myMembership?.encryptedGroupKey) {
          const unwrapped = await unwrapGroupKeyPacket({
            myKeys,
            conversationId: conversation.id,
            encryptedGroupKeyJson: myMembership.encryptedGroupKey,
          });
          if (unwrapped && unwrapped.version === targetVersion) {
            existingKey = unwrapped.aesKey;
          }
        }
      }

      if (existingKey) {
        return { ready: true, version: targetVersion };
      }

      // 3. No group key exists yet at targetVersion — bootstrap if all members have E2EE public keys
      const memberKeys: Array<{ userId: string; publicKey: string }> = [];
      for (const m of conversation.members) {
        let pub = m.user?.e2eePublicKey || peerKeyLookupCacheRef.current.get(m.userId) || null;
        if (!pub && m.userId === user.id) pub = myKeys.publicKeyStr;
        if (!pub) {
          try {
            const prof = await api.users.getProfile(m.userId);
            if (prof.user?.e2eePublicKey) {
              pub = prof.user.e2eePublicKey;
              peerKeyLookupCacheRef.current.set(m.userId, pub);
            }
          } catch {}
        }
        if (pub) memberKeys.push({ userId: m.userId, publicKey: pub });
      }

      if (memberKeys.length < conversation.members.length) {
        return {
          ready: false,
          version: targetVersion,
          reason: "Waiting for all group members to open app & register E2EE keys",
        };
      }

      try {
        const { envelopes } = await createAndWrapGroupKeyForMembers({
          myKeys,
          conversationId: conversation.id,
          version: targetVersion,
          members: memberKeys,
        });
        await api.conversations.setGroupKeys(conversation.id, targetVersion, envelopes);
        return { ready: true, version: targetVersion };
      } catch {
        return { ready: false, version: targetVersion, reason: "Failed to distribute group E2EE key" };
      }
    },
    [myKeys, user]
  );

  const decryptSingleMessage = useCallback(
    async (message: Message, conversation?: Conversation): Promise<DecryptedMessageContent | null> => {
      if (!message.ciphertext) return null;
      const cacheKey = `${message.id}:${message.editedAt || ""}:${myKeys?.fingerprint || "none"}`;
      const existing = decryptedCacheRef.current.get(cacheKey);
      if (existing && !existing.locked) return existing;

      if (conversation?.type === "GROUP" && myKeys && user) {
        const myMembership = conversation.members.find((m) => m.userId === user.id);
        if (myMembership?.encryptedGroupKey) {
          await unwrapGroupKeyPacket({
            myKeys,
            conversationId: conversation.id,
            encryptedGroupKeyJson: myMembership.encryptedGroupKey,
          });
        }
      }

      let peerPub: string | null | undefined;
      if (conversation?.type === "DIRECT" && user) {
        const other = conversation.members.find((m) => m.userId !== user.id)?.user;
        peerPub = other?.e2eePublicKey || (other?.id ? peerKeyLookupCacheRef.current.get(other.id) : null);
      }

      const result = await decryptMessageEnvelope({
        ciphertext: message.ciphertext,
        conversationId: message.conversationId,
        senderId: message.senderId,
        myKeys,
        peerPublicKeyStr: peerPub,
      });
      decryptedCacheRef.current.set(cacheKey, result);
      return result;
    },
    [myKeys, user]
  );

  const decryptMessageList = useCallback(
    async (messages: Message[], conversation?: Conversation) => {
      const toDecrypt = messages.filter((m) => {
        if (!m.ciphertext || m.deletedAt) return false;
        const cacheKey = `${m.id}:${m.editedAt || ""}:${myKeys?.fingerprint || "none"}`;
        const hit = decryptedCacheRef.current.get(cacheKey);
        if (hit && !hit.locked) return false;
        return !inflightDecryptsRef.current.has(cacheKey);
      });
      if (toDecrypt.length === 0) return;

      for (const m of toDecrypt) {
        const cacheKey = `${m.id}:${m.editedAt || ""}:${myKeys?.fingerprint || "none"}`;
        inflightDecryptsRef.current.add(cacheKey);
      }

      try {
        await Promise.all(toDecrypt.map((m) => decryptSingleMessage(m, conversation)));
      } finally {
        for (const m of toDecrypt) {
          const cacheKey = `${m.id}:${m.editedAt || ""}:${myKeys?.fingerprint || "none"}`;
          inflightDecryptsRef.current.delete(cacheKey);
        }
        setCacheVersion((n) => n + 1);
      }
    },
    [decryptSingleMessage, myKeys?.fingerprint]
  );

  const getCachedMessage = useCallback(
    (message: Message): DecryptedMessageContent | null => {
      if (!message.ciphertext) return null;
      const cacheKey = `${message.id}:${message.editedAt || ""}:${myKeys?.fingerprint || "none"}`;
      return decryptedCacheRef.current.get(cacheKey) || null;
    },
    [myKeys?.fingerprint, cacheVersion]
  );

  const prepareEncryptedMessage = useCallback(
    async (
      conversation: Conversation,
      payload: { text?: string; files?: E2eeFileSecret[]; replyHint?: string }
    ): Promise<{ encrypted: boolean; ciphertext?: string }> => {
      if (!supported || !myKeys || !user) return { encrypted: false };

      if (conversation.type === "DIRECT") {
        const other = conversation.members.find((m) => m.userId !== user.id)?.user;
        if (!other) return { encrypted: false };
        let peerPub = other.e2eePublicKey || peerKeyLookupCacheRef.current.get(other.id) || null;
        if (!peerPub) {
          try {
            const prof = await api.users.getProfile(other.id);
            if (prof.user?.e2eePublicKey) {
              peerPub = prof.user.e2eePublicKey;
              peerKeyLookupCacheRef.current.set(other.id, peerPub);
            }
          } catch {}
        }
        if (!peerPub) return { encrypted: false };

        const ciphertext = await encryptDirectPayload({
          myKeys,
          peerPublicKeyStr: peerPub,
          conversationId: conversation.id,
          payload: {
            ...(payload.text ? { t: payload.text } : {}),
            ...(payload.files?.length ? { f: payload.files } : {}),
            ...(payload.replyHint ? { rep: payload.replyHint } : {}),
          },
        });
        return { encrypted: true, ciphertext };
      }

      // GROUP E2EE
      const grp = await ensureGroupKeyReady(conversation);
      if (!grp.ready) return { encrypted: false };
      const ciphertext = await encryptGroupPayload({
        myKeys,
        conversationId: conversation.id,
        groupVersion: grp.version,
        payload: {
          ...(payload.text ? { t: payload.text } : {}),
          ...(payload.files?.length ? { f: payload.files } : {}),
          ...(payload.replyHint ? { rep: payload.replyHint } : {}),
        },
      });
      return { encrypted: true, ciphertext };
    },
    [supported, myKeys, user, ensureGroupKeyReady]
  );

  const getConversationSecurityInfo = useCallback(
    async (conversation: Conversation) => {
      const myFp = myKeys?.fingerprint || "Generating...";
      if (!supported || !myKeys || !user) {
        return {
          active: false,
          safetyNumber: "Unavailable in insecure context",
          myFingerprint: myFp,
          algorithm: "TLS Transport",
          statusLabel: "Waiting for device keys",
        };
      }

      if (conversation.type === "DIRECT") {
        const other = conversation.members.find((m) => m.userId !== user.id)?.user;
        let peerPub = other?.e2eePublicKey || (other?.id ? peerKeyLookupCacheRef.current.get(other.id) : null);
        if (!peerPub && other?.id) {
          try {
            const prof = await api.users.getProfile(other.id);
            if (prof.user?.e2eePublicKey) {
              peerPub = prof.user.e2eePublicKey;
              peerKeyLookupCacheRef.current.set(other.id, peerPub);
            }
          } catch {}
        }
        if (!other || !peerPub) {
          return {
            active: false,
            safetyNumber: "Waiting for peer to sign in with E2EE",
            myFingerprint: myFp,
            algorithm: "ECDH P-256 + AES-256-GCM",
            statusLabel: "Pending peer device key",
          };
        }
        const safetyNumber = await computePairwiseSafetyNumber(user.id, myKeys.publicKeyStr, other.id, peerPub);
        return {
          active: true,
          safetyNumber,
          myFingerprint: myFp,
          algorithm: "ECDH P-256 + HKDF-SHA256 + AES-256-GCM",
          statusLabel: "End-to-End Encrypted (Direct)",
        };
      }

      const grp = await ensureGroupKeyReady(conversation);
      const safetyNumber = await computeGroupSafetyNumber(
        conversation.id,
        conversation.members.map((m) => ({
          userId: m.userId,
          publicKey: m.userId === user.id ? myKeys.publicKeyStr : m.user?.e2eePublicKey,
        }))
      );
      return {
        active: grp.ready,
        safetyNumber,
        myFingerprint: myFp,
        algorithm: `Group Sender Key v${grp.version} (AES-256-GCM)`,
        statusLabel: grp.ready ? `End-to-End Encrypted (Group v${grp.version})` : grp.reason || "Group key pending",
      };
    },
    [myKeys, supported, user, ensureGroupKeyReady]
  );

  const createPinBackup = useCallback(
    async (pin: string) => {
      if (!myKeys) throw new Error("No local E2EE key available to back up.");
      const encryptedBackup = await exportPinProtectedKeyBackup(myKeys, pin);
      await api.users.saveE2eeBackup(encryptedBackup);
      setHasBackup(true);
      if (user) updateUser({ ...user, hasE2eeBackup: true });
    },
    [myKeys, user, updateUser]
  );

  const restoreFromPinBackup = useCallback(
    async (pin: string) => {
      if (!user) throw new Error("Not signed in");
      const res = await api.users.getE2eeBackup();
      if (!res.encryptedBackup) throw new Error("No encrypted key backup found on server.");
      const restored = await importPinProtectedKeyBackup(user.id, res.encryptedBackup, pin);
      setMyKeys(restored);
      setNeedsBackupRestore(false);
      decryptedCacheRef.current.clear();
      setCacheVersion((n) => n + 1);
      if (!user.e2eePublicKey || canonicalPublicKeyString(user.e2eePublicKey) !== restored.publicKeyStr) {
        await syncPublicKeyToServer(restored);
      }
    },
    [user, syncPublicKeyToServer]
  );

  const generateFreshDeviceKeys = useCallback(async () => {
    if (!user) return;
    const fresh = await generateIdentityKeyPair(user.id, (user.e2eeKeyVersion || 1) + 1);
    setMyKeys(fresh);
    setNeedsBackupRestore(false);
    decryptedCacheRef.current.clear();
    setCacheVersion((n) => n + 1);
    await syncPublicKeyToServer(fresh);
  }, [user, syncPublicKeyToServer]);

  return (
    <E2eeContext.Provider
      value={{
        ready,
        supported,
        myKeys,
        fingerprint: myKeys?.fingerprint || null,
        hasBackup,
        needsBackupRestore,
        cacheVersion,
        getCachedMessage,
        decryptMessageList,
        decryptSingleMessage,
        prepareEncryptedMessage,
        ensureGroupKeyReady,
        getConversationSecurityInfo,
        createPinBackup,
        restoreFromPinBackup,
        generateFreshDeviceKeys,
      }}
    >
      {children}
    </E2eeContext.Provider>
  );
};

export function useE2ee() {
  const ctx = useContext(E2eeContext);
  if (!ctx) throw new Error("useE2ee must be used inside E2eeProvider");
  return ctx;
}
