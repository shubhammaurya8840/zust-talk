import {
  User,
  Conversation,
  Message,
  NearbyUser,
  ConnectionRequestItem,
  SocialLinks,
  PollData,
  AssistantState,
  AssistantMessage,
  ScheduledAction,
  AssistantTask,
} from "../types";

const TOKEN_KEY = "india_chat_access_token";
const REFRESH_KEY = "india_chat_refresh_token";

export const API_BASE = import.meta.env.VITE_API_URL
  ? String(import.meta.env.VITE_API_URL).replace(/\/$/, "")
  : "";

export function getFullUrl(path?: string | null): string {
  if (!path) return "";
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  return `${API_BASE}${path.startsWith("/") ? "" : "/"}${path}`;
}

export function getStoredToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function setTokens(accessToken: string, refreshToken?: string) {
  sessionStorage.setItem(TOKEN_KEY, accessToken);
  if (refreshToken) sessionStorage.setItem(REFRESH_KEY, refreshToken);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem("bharatchat_token");
}

export function clearTokens() {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem("bharatchat_token");
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const url = endpoint.startsWith("http") ? endpoint : `${API_BASE}${endpoint}`;
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});

  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const controller = !options.signal ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 45000) : null;

  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      headers,
      signal: options.signal || controller?.signal,
    });
  } catch (err: any) {
    if (err?.name === "AbortError") {
      throw new Error("Server took too long to respond (timeout). Please try again.");
    }
    throw err;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }

  if (res.status === 401 && sessionStorage.getItem(REFRESH_KEY)) {
    const refreshToken = sessionStorage.getItem(REFRESH_KEY);
    try {
      const refreshRes = await fetch(`${API_BASE}/api/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken }),
      });
      if (refreshRes.ok) {
        const refreshData = await refreshRes.json();
        setTokens(refreshData.accessToken, refreshData.refreshToken);
        headers.set("Authorization", `Bearer ${refreshData.accessToken}`);
        res = await fetch(url, { ...options, headers });
      } else {
        clearTokens();
        window.dispatchEvent(new Event("auth:expired"));
      }
    } catch {
      clearTokens();
      window.dispatchEvent(new Event("auth:expired"));
    }
  }

  const rawText = await res.text();
  let data: any = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = { message: rawText || `Request failed with status ${res.status}` };
  }

  if (!res.ok) {
    throw new Error(data.message || `Request failed with status ${res.status}`);
  }
  return data;
}

export const api = {
  auth: {
    login: (credentials: { identifier: string; password: string }) =>
      request<{ success: boolean; user: User; accessToken: string; refreshToken: string }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify(credentials),
      }),

    sendEmailOtp: (email: string, purpose: "REGISTER" | "RESET_PASSWORD") =>
      request<{
        success: boolean;
        message: string;
        deliveryMode: "webhook" | "brevo" | "resend" | "smtp" | "ethereal" | "console" | "failed";
        devOtp?: string;
        previewUrl?: string;
      }>("/api/auth/email/send-otp", {
        method: "POST",
        body: JSON.stringify({ email, purpose }),
      }),

    verifyEmailOtp: (email: string, code: string, purpose: "REGISTER" | "RESET_PASSWORD") =>
      request<{ success: boolean; verificationToken: string; email: string }>("/api/auth/email/verify-otp", {
        method: "POST",
        body: JSON.stringify({ email, code, purpose }),
      }),

    resetPasswordWithOtp: (payload: {
      email: string;
      newPassword: string;
      code?: string;
      verificationToken?: string;
    }) =>
      request<{ success: boolean; message: string }>("/api/auth/forgot-password/reset", {
        method: "POST",
        body: JSON.stringify(payload),
      }),

    changePassword: (currentPassword: string, newPassword: string) =>
      request<{ success: boolean; message: string }>("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
      }),

    register: (data: {
      username: string;
      displayName: string;
      password: string;
      email: string;
      verificationToken: string;
      primaryLanguage?: string;
      identifier?: string;
      phone?: string;
    }) =>
      request<{ success: boolean; user: User; accessToken: string; refreshToken: string }>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify(data),
      }),

    requestOtp: (destination: string) =>
      request<{
        success: boolean;
        message: string;
        devOtp?: string;
        userExists?: boolean;
        isNewUser?: boolean;
        username?: string;
        displayName?: string;
      }>("/api/auth/otp/request", {
        method: "POST",
        body: JSON.stringify({ destination }),
      }),

    checkUsername: (username: string) =>
      request<{ success: boolean; available: boolean }>(
        `/api/auth/check-username?username=${encodeURIComponent(username)}`
      ),

    verifyOtp: (payload: { destination: string; code: string; username?: string; displayName?: string }) =>
      request<{ success: boolean; user: User; accessToken: string; refreshToken: string }>("/api/auth/otp/verify", {
        method: "POST",
        body: JSON.stringify(payload),
      }),

    getMe: () =>
      request<{ success: boolean; user: User }>("/api/auth/me"),

    logout: () =>
      request<{ success: boolean; message: string }>("/api/auth/logout", { method: "POST" }),
  },

  users: {
    search: (query: string) =>
      request<{ success: boolean; users: User[] }>(`/api/users/search?q=${encodeURIComponent(query)}`),

    lookupByUsername: (username: string) =>
      request<{ success: boolean; user: User }>(`/api/users/lookup/${encodeURIComponent(username.replace(/^@/, ""))}`),

    getProfile: (userId: string) =>
      request<{ success: boolean; user: User }>(`/api/users/${userId}`),

    updateMe: (data: {
      displayName?: string;
      username?: string;
      bio?: string | null;
      avatarUrl?: string | null;
      primaryLanguage?: string;
      socialLinks?: SocialLinks | null;
    }) =>
      request<{ success: boolean; user: User }>("/api/users/me", {
        method: "PATCH",
        body: JSON.stringify(data),
      }),

    sendEmailVerificationOtp: (email: string) =>
      request<{
        success: boolean;
        message: string;
        deliveryMode: string;
        devOtp?: string;
      }>("/api/users/me/email/send-otp", {
        method: "POST",
        body: JSON.stringify({ email }),
      }),

    verifyAndUpdateEmail: (email: string, code: string) =>
      request<{ success: boolean; message: string; user: User }>("/api/users/me/email/verify", {
        method: "POST",
        body: JSON.stringify({ email, code }),
      }),

    updateE2eeKey: (publicKey: string, deviceName?: string) =>
      request<{ success: boolean; user: User }>("/api/users/me/e2ee-keys", {
        method: "POST",
        body: JSON.stringify({ publicKey, deviceName }),
      }),

    getE2eeBackup: () =>
      request<{
        success: boolean;
        hasBackup: boolean;
        encryptedBackup: string | null;
        e2eePublicKey: string | null;
        e2eeKeyVersion: number;
      }>("/api/users/me/e2ee-backup"),

    saveE2eeBackup: (encryptedBackup: string) =>
      request<{ success: boolean; hasBackup: boolean; message: string }>("/api/users/me/e2ee-backup", {
        method: "POST",
        body: JSON.stringify({ encryptedBackup }),
      }),

    block: (userId: string) =>
      request<{ success: boolean; message: string }>(`/api/users/${userId}/block`, { method: "POST" }),

    unblock: (userId: string) =>
      request<{ success: boolean; message: string }>(`/api/users/${userId}/block`, { method: "DELETE" }),

    report: (userId: string, reason: string, details?: string) =>
      request<{ success: boolean; reportId: string }>(`/api/users/${userId}/report`, {
        method: "POST",
        body: JSON.stringify({ reason, details }),
      }),
  },

  conversations: {
    list: () =>
      request<{ success: boolean; conversations: Conversation[] }>("/api/conversations"),

    getById: (conversationId: string) =>
      request<{ success: boolean; conversation: Conversation }>(`/api/conversations/${conversationId}`),

    toggleArchive: (conversationId: string, archived: boolean) =>
      request<{ success: boolean; archived: boolean; archivedAt?: string | null }>(
        `/api/conversations/${conversationId}/archive`,
        {
          method: "POST",
          body: JSON.stringify({ archived }),
        }
      ),

    sendSecurityAlert: (conversationId: string, kind: "screenshot" | "screen_record") =>
      request<{ success: boolean; message: Message }>(
        `/api/conversations/${conversationId}/security-alert`,
        {
          method: "POST",
          body: JSON.stringify({ kind }),
        }
      ),

    createDirect: (userId: string) =>
      request<{ success: boolean; conversation: Conversation; existing?: boolean }>("/api/conversations/direct", {
        method: "POST",
        body: JSON.stringify({ userId }),
      }),

    createGroup: (title: string, memberIds: string[]) =>
      request<{ success: boolean; conversation: Conversation }>("/api/conversations/group", {
        method: "POST",
        body: JSON.stringify({ title, memberIds }),
      }),

    updateGroup: (conversationId: string, title: string) =>
      request<{ success: boolean; conversation: Conversation }>(`/api/conversations/${conversationId}`, {
        method: "PATCH",
        body: JSON.stringify({ title }),
      }),

    getMembers: (conversationId: string) =>
      request<{ success: boolean; members: Conversation["members"] }>(`/api/conversations/${conversationId}/members`),

    addMember: (conversationId: string, userId: string) =>
      request<{ success: boolean; member: Conversation["members"][0] }>(`/api/conversations/${conversationId}/members`, {
        method: "POST",
        body: JSON.stringify({ userId }),
      }),

    removeMember: (conversationId: string, userId: string) =>
      request<{ success: boolean; message: string; e2eeKeyVersion?: number }>(`/api/conversations/${conversationId}/members/${userId}`, {
        method: "DELETE",
      }),

    setGroupKeys: (
      conversationId: string,
      keyVersion: number,
      envelopes: Array<{ userId: string; encryptedGroupKey: string }>
    ) =>
      request<{ success: boolean; conversationId: string; e2eeKeyVersion: number; updatedMembers: number }>(
        `/api/conversations/${conversationId}/e2ee/group-keys`,
        {
          method: "POST",
          body: JSON.stringify({ keyVersion, envelopes }),
        }
      ),
  },

  messages: {
    getHistory: (conversationId: string, limit = 40, cursor?: string) => {
      let url = `/api/messages/conversation/${conversationId}?limit=${limit}`;
      if (cursor) url += `&cursor=${cursor}`;
      return request<{ success: boolean; messages: Message[]; nextCursor?: string | null }>(url);
    },

    send: (payload: {
      conversationId: string;
      body?: string;
      ciphertext?: string;
      type?: "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT" | "VOICE" | "SYSTEM";
      isViewOnce?: boolean;
      replyToId?: string;
      attachments?: Array<{
        originalName: string;
        storagePath: string;
        mimeType: string;
        sizeBytes: number;
      }>;
    }) =>
      request<{ success: boolean; message: Message }>("/api/messages", {
        method: "POST",
        body: JSON.stringify(payload),
      }),

    openViewOnce: (messageId: string) =>
      request<{
        success: boolean;
        attachments: Array<{
          id: string;
          originalName: string;
          storagePath: string;
          mimeType: string;
          sizeBytes: number;
        }>;
        viewedAt: string;
      }>(`/api/messages/${messageId}/view-once`, {
        method: "POST",
      }),

    edit: (messageId: string, bodyOrPayload: string | { body?: string; ciphertext?: string }) =>
      request<{ success: boolean; message: Message }>(`/api/messages/${messageId}`, {
        method: "PATCH",
        body: JSON.stringify(
          typeof bodyOrPayload === "string" ? { body: bodyOrPayload } : bodyOrPayload
        ),
      }),

    remove: (messageId: string) =>
      request<{ success: boolean; message: Message }>(`/api/messages/${messageId}`, {
        method: "DELETE",
      }),

    markRead: (messageId: string) =>
      request<{ success: boolean }>(`/api/messages/${messageId}/read`, {
        method: "POST",
      }),

    markConversationRead: (conversationId: string) =>
      request<{ success: boolean }>(`/api/messages/conversation/${conversationId}/read`, {
        method: "POST",
      }),
  },

  uploads: {
    upload: async (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      const res = await request<{
        success: boolean;
        file: {
          originalName: string;
          filename: string;
          mimeType: string;
          sizeBytes: number;
          url: string;
        };
      }>("/api/uploads", {
        method: "POST",
        body: formData,
      });
      return res.file;
    },
  },

  translate: {
    convert: (text: string, targetLang = "en", sourceLang = "auto") =>
      request<{
        success: boolean;
        originalText: string;
        translatedText: string;
        intermediateHindi?: string;
        detectedSource: string;
        converted: boolean;
      }>("/api/translate", {
        method: "POST",
        body: JSON.stringify({ text, targetLang, sourceLang }),
      }),
  },

  nearby: {
    getSettings: () =>
      request<{
        success: boolean;
        settings: {
          discoveryEnabled: boolean;
          invisibleMode: boolean;
          isPresenceActive: boolean;
        };
      }>("/api/nearby/settings"),

    updateSettings: (data: { discoveryEnabled?: boolean; invisibleMode?: boolean }) =>
      request<{
        success: boolean;
        settings: {
          discoveryEnabled: boolean;
          invisibleMode: boolean;
        };
      }>("/api/nearby/settings", {
        method: "PATCH",
        body: JSON.stringify(data),
      }),

    scan: (payload: { latitude: number; longitude: number; accuracy?: number }) =>
      request<{
        success: boolean;
        nearbyUsers: NearbyUser[];
        scannedAt: string;
        expiresInSeconds: number;
      }>("/api/nearby/scan", {
        method: "POST",
        body: JSON.stringify(payload),
      }),

    stop: () =>
      request<{ success: boolean }>("/api/nearby/stop", {
        method: "POST",
      }),

    getRequests: () =>
      request<{
        success: boolean;
        incoming: ConnectionRequestItem[];
        outgoing: ConnectionRequestItem[];
      }>("/api/nearby/requests"),

    sendRequest: (toUserId: string, message?: string) =>
      request<{
        success: boolean;
        request: ConnectionRequestItem;
        conversationId?: string;
        alreadyConnected?: boolean;
        autoAccepted?: boolean;
      }>("/api/nearby/requests", {
        method: "POST",
        body: JSON.stringify({ toUserId, message }),
      }),

    respondRequest: (requestId: string, action: "ACCEPT" | "REJECT") =>
      request<{
        success: boolean;
        request: ConnectionRequestItem;
        conversationId?: string;
      }>(`/api/nearby/requests/${requestId}/respond`, {
        method: "POST",
        body: JSON.stringify({ action }),
      }),

    cancelRequest: (requestId: string) =>
      request<{ success: boolean }>(`/api/nearby/requests/${requestId}`, {
        method: "DELETE",
      }),
  },

  polls: {
    create: (payload: { conversationId: string; question: string; options: string[]; allowMultiple?: boolean }) =>
      request<{ success: boolean; message: Message; poll: PollData }>("/api/polls", {
        method: "POST",
        body: JSON.stringify(payload),
      }),

    vote: (pollId: string, optionId: string) =>
      request<{ success: boolean; poll: PollData }>(`/api/polls/${pollId}/vote`, {
        method: "POST",
        body: JSON.stringify({ optionId }),
      }),
  },

  ai: {
    getState: () => request<{ success: boolean } & AssistantState>("/api/ai/state"),

    clearHistory: () =>
      request<{ success: boolean } & AssistantState>("/api/ai/history", {
        method: "DELETE",
      }),

    sendCommand: (text: string) =>
      request<{
        success: boolean;
        userMessage: AssistantMessage;
        assistantMessage: AssistantMessage;
        callTrigger?: {
          conversationId: string;
          otherUser: { id: string; username: string; displayName: string; avatarUrl?: string | null };
          isVideo: boolean;
        };
        createdConversationId?: string;
        state: AssistantState;
      }>("/api/ai/command", {
        method: "POST",
        body: JSON.stringify({
          text,
          tzOffsetMinutes: new Date().getTimezoneOffset(),
        }),
      }),

    confirmAction: (messageId: string, overrides?: Record<string, any>) =>
      request<{
        success: boolean;
        alreadyHandled?: boolean;
        message: string;
        callTrigger?: {
          conversationId: string;
          otherUser: { id: string; username: string; displayName: string; avatarUrl?: string | null };
          isVideo: boolean;
        };
        createdConversationId?: string;
        state: AssistantState;
      }>("/api/ai/confirm", {
        method: "POST",
        body: JSON.stringify({ messageId, overrides }),
      }),

    cancelAction: (messageId: string) =>
      request<{ success: boolean; state: AssistantState }>("/api/ai/cancel", {
        method: "POST",
        body: JSON.stringify({ messageId }),
      }),

    updateScheduled: (id: string, data: { scheduledFor?: string; text?: string }) =>
      request<{ success: boolean; scheduledAction: ScheduledAction }>(`/api/ai/scheduled/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),

    deleteScheduled: (id: string) =>
      request<{ success: boolean; scheduledAction?: ScheduledAction }>(`/api/ai/scheduled/${id}`, {
        method: "DELETE",
      }),

    createTask: (title: string, dueAt?: string) =>
      request<{ success: boolean; task: AssistantTask }>("/api/ai/tasks", {
        method: "POST",
        body: JSON.stringify({ title, dueAt }),
      }),

    updateTask: (id: string, data: { title?: string; status?: "PENDING" | "COMPLETED" }) =>
      request<{ success: boolean; task: AssistantTask }>(`/api/ai/tasks/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),

    deleteTask: (id: string) =>
      request<{ success: boolean }>(`/api/ai/tasks/${id}`, {
        method: "DELETE",
      }),
  },
};
