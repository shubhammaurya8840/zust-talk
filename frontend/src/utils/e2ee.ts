// End-to-End Encryption (E2EE) Engine built on native browser Web Crypto API (ECDH P-256 + HKDF-SHA256 + AES-256-GCM)

export interface StoredIdentityKeys {
  userId: string;
  publicKeyJwk: JsonWebKey;
  privateKeyJwk: JsonWebKey;
  publicKeyStr: string;
  fingerprint: string;
  keyVersion: number;
}

export interface E2eeFileSecret {
  keyB64: string;
  ivB64: string;
  mimeType: string;
  originalName: string;
  sizeBytes: number;
}

export interface E2eePlainPayload {
  t?: string;
  f?: E2eeFileSecret[];
  rep?: string;
}

export interface E2eeEnvelopeV1 {
  v: 1;
  mode: "DIRECT" | "GROUP";
  alg: "ECDH-P256-AES256GCM" | "GROUP-AES256GCM";
  iv: string;
  ct: string;
  sId: string;
  sPub: string;
  rPub?: string;
  gv?: number;
}

export interface WrappedGroupKeyPacket {
  v: 1;
  gv: number;
  senderId: string;
  senderPub: string;
  iv: string;
  ct: string;
}

export interface DecryptedMessageContent {
  decrypted: boolean;
  locked?: boolean;
  lockReason?: string;
  text: string | null;
  files?: E2eeFileSecret[];
  replyHint?: string;
}

const DB_NAME = "zust_e2ee_keystore_v1";
const DB_VERSION = 1;
const IDENTITY_STORE = "identity";
const GROUP_STORE = "group_keys";

const memoryIdentityFallback = new Map<string, StoredIdentityKeys>();
const memoryGroupKeyFallback = new Map<string, { rawKeyB64: string; version: number }>();
const derivedDirectKeyCache = new Map<string, CryptoKey>();
const groupCryptoKeyCache = new Map<string, CryptoKey>();
const decryptedBlobUrlCache = new Map<string, string>();

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function requireSubtle(): SubtleCrypto {
  if (typeof window === "undefined" || !window.crypto?.subtle) {
    throw new Error("Web Crypto API requires HTTPS or localhost.");
  }
  return window.crypto.subtle;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function canonicalPublicKeyString(jwkOrStr: JsonWebKey | string): string {
  const jwk: JsonWebKey =
    typeof jwkOrStr === "string" ? (JSON.parse(jwkOrStr) as JsonWebKey) : jwkOrStr;
  return JSON.stringify({
    crv: jwk.crv || "P-256",
    kty: jwk.kty || "EC",
    x: jwk.x || "",
    y: jwk.y || "",
  });
}

function openE2eeDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDENTITY_STORE)) {
          db.createObjectStore(IDENTITY_STORE, { keyPath: "userId" });
        }
        if (!db.objectStoreNames.contains(GROUP_STORE)) {
          db.createObjectStore(GROUP_STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openE2eeDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve((req.result as T) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(storeName: string, value: any): Promise<void> {
  const db = await openE2eeDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getStoredIdentityKeys(userId: string): Promise<StoredIdentityKeys | null> {
  const mem = memoryIdentityFallback.get(userId);
  if (mem) return mem;
  const fromDb = await idbGet<StoredIdentityKeys>(IDENTITY_STORE, userId);
  if (fromDb) {
    memoryIdentityFallback.set(userId, fromDb);
    return fromDb;
  }
  return null;
}

export async function saveIdentityKeys(keys: StoredIdentityKeys): Promise<void> {
  memoryIdentityFallback.set(keys.userId, keys);
  derivedDirectKeyCache.clear();
  await idbPut(IDENTITY_STORE, keys);
}

export async function computeDigestDigits(input: string, blocks = 12): Promise<string> {
  const subtle = requireSubtle();
  let digest = new Uint8Array(await subtle.digest("SHA-256", encoder.encode(input)));
  // Iterative hash strengthening for numeric safety digits
  for (let r = 0; r < 2; r++) {
    digest = new Uint8Array(await subtle.digest("SHA-256", digest));
  }
  let digits = "";
  for (let i = 0; i + 1 < digest.length && digits.length < blocks * 5; i += 2) {
    const val = ((digest[i] << 8) | digest[i + 1]) % 100000;
    digits += String(val).padStart(5, "0");
  }
  return digits
    .slice(0, blocks * 5)
    .match(/.{1,5}/g)
    ?.join(" ") || "";
}

export async function computePublicKeyFingerprint(publicKeyStr: string): Promise<string> {
  const canon = canonicalPublicKeyString(publicKeyStr);
  return computeDigestDigits(`zust-fp:${canon}`, 6);
}

export async function computePairwiseSafetyNumber(
  userIdA: string,
  pubKeyA: string,
  userIdB: string,
  pubKeyB: string
): Promise<string> {
  const cA = `${userIdA}:${canonicalPublicKeyString(pubKeyA)}`;
  const cB = `${userIdB}:${canonicalPublicKeyString(pubKeyB)}`;
  const pair = [cA, cB].sort().join("|");
  return computeDigestDigits(`zust-direct-safety:${pair}`, 12);
}

export async function computeGroupSafetyNumber(
  conversationId: string,
  members: Array<{ userId: string; publicKey?: string | null }>
): Promise<string> {
  const sorted = members
    .map((m) => `${m.userId}:${m.publicKey ? canonicalPublicKeyString(m.publicKey) : "missing"}`)
    .sort()
    .join("|");
  return computeDigestDigits(`zust-group-safety:${conversationId}:${sorted}`, 12);
}

export async function generateIdentityKeyPair(userId: string, keyVersion = 1): Promise<StoredIdentityKeys> {
  const subtle = requireSubtle();
  const keyPair = await subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const publicKeyJwk = await subtle.exportKey("jwk", keyPair.publicKey);
  const privateKeyJwk = await subtle.exportKey("jwk", keyPair.privateKey);
  const publicKeyStr = canonicalPublicKeyString(publicKeyJwk);
  const fingerprint = await computePublicKeyFingerprint(publicKeyStr);

  const stored: StoredIdentityKeys = {
    userId,
    publicKeyJwk: JSON.parse(publicKeyStr) as JsonWebKey,
    privateKeyJwk,
    publicKeyStr,
    fingerprint,
    keyVersion,
  };
  await saveIdentityKeys(stored);
  return stored;
}

async function importPrivateEcdhKey(privateKeyJwk: JsonWebKey): Promise<CryptoKey> {
  return requireSubtle().importKey(
    "jwk",
    privateKeyJwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"]
  );
}

async function importPublicEcdhKey(publicKeyStr: string): Promise<CryptoKey> {
  const jwk = JSON.parse(canonicalPublicKeyString(publicKeyStr)) as JsonWebKey;
  return requireSubtle().importKey(
    "jwk",
    jwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
}

export async function deriveDirectSharedAesKey(
  myPrivateKeyJwk: JsonWebKey,
  peerPublicKeyStr: string,
  saltContext: string
): Promise<CryptoKey> {
  const subtle = requireSubtle();
  const canonPeer = canonicalPublicKeyString(peerPublicKeyStr);
  const cacheKey = `${myPrivateKeyJwk.x || ""}:${canonPeer}:${saltContext}`;
  const existing = derivedDirectKeyCache.get(cacheKey);
  if (existing) return existing;

  const [privKey, pubKey] = await Promise.all([
    importPrivateEcdhKey(myPrivateKeyJwk),
    importPublicEcdhKey(canonPeer),
  ]);

  const sharedBits = await subtle.deriveBits(
    { name: "ECDH", public: pubKey },
    privKey,
    256
  );

  const hkdfBase = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  const aesKey = await subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(encoder.encode(saltContext)),
      info: toArrayBuffer(encoder.encode("zust-talk-e2ee-v1")),
    },
    hkdfBase,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );

  derivedDirectKeyCache.set(cacheKey, aesKey);
  return aesKey;
}

async function aesGcmEncryptString(aesKey: CryptoKey, plaintext: string): Promise<{ iv: string; ct: string }> {
  const subtle = requireSubtle();
  const ivBytes = window.crypto.getRandomValues(new Uint8Array(12));
  const encryptedBuf = await subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(ivBytes) },
    aesKey,
    toArrayBuffer(encoder.encode(plaintext))
  );
  return {
    iv: bytesToBase64(ivBytes),
    ct: bytesToBase64(new Uint8Array(encryptedBuf)),
  };
}

async function aesGcmDecryptString(aesKey: CryptoKey, ivB64: string, ctB64: string): Promise<string> {
  const subtle = requireSubtle();
  const plainBuf = await subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(base64ToBytes(ivB64)) },
    aesKey,
    toArrayBuffer(base64ToBytes(ctB64))
  );
  return decoder.decode(plainBuf);
}

export async function encryptDirectPayload(params: {
  myKeys: StoredIdentityKeys;
  peerPublicKeyStr: string;
  conversationId: string;
  payload: E2eePlainPayload;
}): Promise<string> {
  const { myKeys, peerPublicKeyStr, conversationId, payload } = params;
  const rPub = canonicalPublicKeyString(peerPublicKeyStr);
  const aesKey = await deriveDirectSharedAesKey(myKeys.privateKeyJwk, rPub, conversationId);
  const { iv, ct } = await aesGcmEncryptString(aesKey, JSON.stringify(payload));
  const envelope: E2eeEnvelopeV1 = {
    v: 1,
    mode: "DIRECT",
    alg: "ECDH-P256-AES256GCM",
    iv,
    ct,
    sId: myKeys.userId,
    sPub: myKeys.publicKeyStr,
    rPub,
  };
  return JSON.stringify(envelope);
}

export async function saveGroupKeyRaw(conversationId: string, version: number, rawKeyB64: string): Promise<void> {
  const id = `${conversationId}:${version}`;
  memoryGroupKeyFallback.set(id, { rawKeyB64, version });
  await idbPut(GROUP_STORE, { id, conversationId, version, rawKeyB64 });
}

export async function getGroupAesKey(conversationId: string, version: number): Promise<CryptoKey | null> {
  const id = `${conversationId}:${version}`;
  const cached = groupCryptoKeyCache.get(id);
  if (cached) return cached;

  let raw = memoryGroupKeyFallback.get(id)?.rawKeyB64;
  if (!raw) {
    const dbRow = await idbGet<{ id: string; rawKeyB64: string; version: number }>(GROUP_STORE, id);
    if (dbRow?.rawKeyB64) {
      raw = dbRow.rawKeyB64;
      memoryGroupKeyFallback.set(id, { rawKeyB64: raw, version: dbRow.version });
    }
  }
  if (!raw) return null;

  const aesKey = await requireSubtle().importKey(
    "raw",
    toArrayBuffer(base64ToBytes(raw)),
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
  groupCryptoKeyCache.set(id, aesKey);
  return aesKey;
}

export async function createAndWrapGroupKeyForMembers(params: {
  myKeys: StoredIdentityKeys;
  conversationId: string;
  version: number;
  members: Array<{ userId: string; publicKey: string }>;
}): Promise<{
  envelopes: Array<{ userId: string; encryptedGroupKey: string }>;
}> {
  const { myKeys, conversationId, version, members } = params;
  const rawBytes = window.crypto.getRandomValues(new Uint8Array(32));
  const rawKeyB64 = bytesToBase64(rawBytes);
  await saveGroupKeyRaw(conversationId, version, rawKeyB64);

  const envelopes: Array<{ userId: string; encryptedGroupKey: string }> = [];
  for (const m of members) {
    const wrapKey = await deriveDirectSharedAesKey(
      myKeys.privateKeyJwk,
      m.publicKey,
      `group-wrap:${conversationId}:v${version}`
    );
    const { iv, ct } = await aesGcmEncryptString(wrapKey, rawKeyB64);
    const packet: WrappedGroupKeyPacket = {
      v: 1,
      gv: version,
      senderId: myKeys.userId,
      senderPub: myKeys.publicKeyStr,
      iv,
      ct,
    };
    envelopes.push({ userId: m.userId, encryptedGroupKey: JSON.stringify(packet) });
  }
  return { envelopes };
}

export async function unwrapGroupKeyPacket(params: {
  myKeys: StoredIdentityKeys;
  conversationId: string;
  encryptedGroupKeyJson: string;
}): Promise<{ version: number; aesKey: CryptoKey } | null> {
  const { myKeys, conversationId, encryptedGroupKeyJson } = params;
  try {
    const packet = JSON.parse(encryptedGroupKeyJson) as WrappedGroupKeyPacket;
    if (!packet?.senderPub || !packet?.iv || !packet?.ct || !packet?.gv) return null;
    const wrapKey = await deriveDirectSharedAesKey(
      myKeys.privateKeyJwk,
      packet.senderPub,
      `group-wrap:${conversationId}:v${packet.gv}`
    );
    const rawKeyB64 = await aesGcmDecryptString(wrapKey, packet.iv, packet.ct);
    await saveGroupKeyRaw(conversationId, packet.gv, rawKeyB64);
    const aesKey = await getGroupAesKey(conversationId, packet.gv);
    return aesKey ? { version: packet.gv, aesKey } : null;
  } catch {
    return null;
  }
}

export async function encryptGroupPayload(params: {
  myKeys: StoredIdentityKeys;
  conversationId: string;
  groupVersion: number;
  payload: E2eePlainPayload;
}): Promise<string> {
  const { myKeys, conversationId, groupVersion, payload } = params;
  const aesKey = await getGroupAesKey(conversationId, groupVersion);
  if (!aesKey) {
    throw new Error("Group encryption key not ready yet.");
  }
  const { iv, ct } = await aesGcmEncryptString(aesKey, JSON.stringify(payload));
  const envelope: E2eeEnvelopeV1 = {
    v: 1,
    mode: "GROUP",
    alg: "GROUP-AES256GCM",
    iv,
    ct,
    sId: myKeys.userId,
    sPub: myKeys.publicKeyStr,
    gv: groupVersion,
  };
  return JSON.stringify(envelope);
}

export async function decryptMessageEnvelope(params: {
  ciphertext: string;
  conversationId: string;
  senderId: string;
  myKeys: StoredIdentityKeys | null;
  peerPublicKeyStr?: string | null;
}): Promise<DecryptedMessageContent> {
  const { ciphertext, conversationId, senderId, myKeys, peerPublicKeyStr } = params;
  if (!myKeys) {
    return {
      decrypted: false,
      locked: true,
      lockReason: "Unlock your E2EE keys on this device to read this message.",
      text: null,
    };
  }

  let env: E2eeEnvelopeV1;
  try {
    env = JSON.parse(ciphertext) as E2eeEnvelopeV1;
  } catch {
    return {
      decrypted: false,
      locked: true,
      lockReason: "Malformed encrypted payload.",
      text: null,
    };
  }

  if (env.mode === "GROUP") {
    const gv = env.gv || 1;
    const groupKey = await getGroupAesKey(conversationId, gv);
    if (!groupKey) {
      return {
        decrypted: false,
        locked: true,
        lockReason: `Missing group encryption key (v${gv}).`,
        text: null,
      };
    }
    try {
      const plainStr = await aesGcmDecryptString(groupKey, env.iv, env.ct);
      const parsed = JSON.parse(plainStr) as E2eePlainPayload;
      return {
        decrypted: true,
        text: parsed.t ?? null,
        files: parsed.f,
        replyHint: parsed.rep,
      };
    } catch {
      return {
        decrypted: false,
        locked: true,
        lockReason: "Unable to decrypt group message with your device key.",
        text: null,
      };
    }
  }

  // DIRECT 1-to-1 decryption: determine the other party's public key
  const candidatePubKeys: string[] = [];
  if (senderId === myKeys.userId) {
    if (env.rPub) candidatePubKeys.push(env.rPub);
    if (peerPublicKeyStr) candidatePubKeys.push(peerPublicKeyStr);
  } else {
    if (env.sPub) candidatePubKeys.push(env.sPub);
    if (peerPublicKeyStr) candidatePubKeys.push(peerPublicKeyStr);
  }

  const seen = new Set<string>();
  for (const pub of candidatePubKeys) {
    try {
      const canon = canonicalPublicKeyString(pub);
      if (seen.has(canon)) continue;
      seen.add(canon);
      const aesKey = await deriveDirectSharedAesKey(myKeys.privateKeyJwk, canon, conversationId);
      const plainStr = await aesGcmDecryptString(aesKey, env.iv, env.ct);
      const parsed = JSON.parse(plainStr) as E2eePlainPayload;
      return {
        decrypted: true,
        text: parsed.t ?? null,
        files: parsed.f,
        replyHint: parsed.rep,
      };
    } catch {
      // Try next candidate key
    }
  }

  return {
    decrypted: false,
    locked: true,
    lockReason: "Encrypted with a previous key — restore your Recovery PIN backup to read.",
    text: null,
  };
}

export async function encryptFileForUpload(file: File): Promise<{
  encryptedFile: File;
  secret: E2eeFileSecret;
}> {
  const subtle = requireSubtle();
  const rawKey = window.crypto.getRandomValues(new Uint8Array(32));
  const ivBytes = window.crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await subtle.importKey("raw", toArrayBuffer(rawKey), { name: "AES-GCM" }, false, ["encrypt"]);
  const fileBuffer = await file.arrayBuffer();
  const cipherBuffer = await subtle.encrypt({ name: "AES-GCM", iv: toArrayBuffer(ivBytes) }, aesKey, fileBuffer);

  const safeId = window.crypto.randomUUID ? window.crypto.randomUUID().slice(0, 8) : Date.now().toString(36);
  const encryptedFile = new File([cipherBuffer], `e2ee_${safeId}.zenc`, {
    type: "application/octet-stream",
  });

  return {
    encryptedFile,
    secret: {
      keyB64: bytesToBase64(rawKey),
      ivB64: bytesToBase64(ivBytes),
      mimeType: file.type || "application/octet-stream",
      originalName: file.name || "attachment",
      sizeBytes: file.size,
    },
  };
}

export async function decryptAttachmentToBlobUrl(storageUrl: string, secret: E2eeFileSecret): Promise<string> {
  const cacheKey = `${storageUrl}|${secret.ivB64}`;
  const cached = decryptedBlobUrlCache.get(cacheKey);
  if (cached) return cached;

  const subtle = requireSubtle();
  const res = await fetch(storageUrl);
  if (!res.ok) throw new Error("Failed to fetch encrypted media");
  const encryptedBuf = await res.arrayBuffer();
  const aesKey = await subtle.importKey(
    "raw",
    toArrayBuffer(base64ToBytes(secret.keyB64)),
    { name: "AES-GCM" },
    false,
    ["decrypt"]
  );
  const plainBuf = await subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(base64ToBytes(secret.ivB64)) },
    aesKey,
    encryptedBuf
  );
  const blob = new Blob([plainBuf], { type: secret.mimeType || "application/octet-stream" });
  const blobUrl = URL.createObjectURL(blob);
  decryptedBlobUrlCache.set(cacheKey, blobUrl);
  return blobUrl;
}

export async function exportPinProtectedKeyBackup(keys: StoredIdentityKeys, pin: string): Promise<string> {
  if (!pin || pin.trim().length < 4) {
    throw new Error("Recovery PIN must be at least 4 characters.");
  }
  const subtle = requireSubtle();
  const saltBytes = window.crypto.getRandomValues(new Uint8Array(16));
  const ivBytes = window.crypto.getRandomValues(new Uint8Array(12));
  const iterations = 150_000;

  const baseKey = await subtle.importKey("raw", encoder.encode(pin.trim()), "PBKDF2", false, ["deriveKey"]);
  const wrapKey = await subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: toArrayBuffer(saltBytes),
      iterations,
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );

  const secretMaterial = JSON.stringify({
    publicKeyJwk: keys.publicKeyJwk,
    privateKeyJwk: keys.privateKeyJwk,
    publicKeyStr: keys.publicKeyStr,
    fingerprint: keys.fingerprint,
    keyVersion: keys.keyVersion,
  });

  const cipherBuf = await subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(ivBytes) },
    wrapKey,
    toArrayBuffer(encoder.encode(secretMaterial))
  );

  return JSON.stringify({
    v: 1,
    alg: "PBKDF2-SHA256-AES256GCM",
    iter: iterations,
    salt: bytesToBase64(saltBytes),
    iv: bytesToBase64(ivBytes),
    ct: bytesToBase64(new Uint8Array(cipherBuf)),
  });
}

export async function importPinProtectedKeyBackup(
  userId: string,
  backupJson: string,
  pin: string
): Promise<StoredIdentityKeys> {
  const subtle = requireSubtle();
  let parsed: { iter: number; salt: string; iv: string; ct: string };
  try {
    parsed = JSON.parse(backupJson);
  } catch {
    throw new Error("Corrupted E2EE key backup format.");
  }

  const baseKey = await subtle.importKey("raw", encoder.encode(pin.trim()), "PBKDF2", false, ["deriveKey"]);
  const wrapKey = await subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: toArrayBuffer(base64ToBytes(parsed.salt)),
      iterations: Number(parsed.iter) || 150_000,
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"]
  );

  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(base64ToBytes(parsed.iv)) },
      wrapKey,
      toArrayBuffer(base64ToBytes(parsed.ct))
    );
  } catch {
    throw new Error("Incorrect Recovery PIN. Could not unlock key backup.");
  }

  const material = JSON.parse(decoder.decode(plainBuf));
  const restored: StoredIdentityKeys = {
    userId,
    publicKeyJwk: material.publicKeyJwk,
    privateKeyJwk: material.privateKeyJwk,
    publicKeyStr: canonicalPublicKeyString(material.publicKeyJwk),
    fingerprint: material.fingerprint || (await computePublicKeyFingerprint(material.publicKeyStr)),
    keyVersion: Number(material.keyVersion) || 1,
  };
  await saveIdentityKeys(restored);
  return restored;
}
