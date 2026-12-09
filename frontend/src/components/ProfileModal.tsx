import React, { useState, useEffect } from "react";
import { useAuth } from "../context/AuthContext";
import { useE2ee } from "../context/E2eeContext";
import { api } from "../api/client";
import { SocialLinks } from "../types";
import { AVATAR_PRESETS, UserAvatar } from "../utils/avatars";
import { TARGET_LANGUAGES } from "../utils/translate";
import { X, User, Check, Edit2, RotateCcw, Lock, Languages, Link2, Mail, ShieldCheck, AlertCircle, KeyRound, Fingerprint, RefreshCw } from "lucide-react";

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: "PROFILE" | "PASSWORD" | "E2EE";
}

export const ProfileModal: React.FC<ProfileModalProps> = ({ isOpen, onClose, initialTab = "PROFILE" }) => {
  const { user, updateUser } = useAuth();
  const {
    myKeys,
    fingerprint,
    hasBackup,
    needsBackupRestore,
    createPinBackup,
    restoreFromPinBackup,
    generateFreshDeviceKeys,
  } = useE2ee();
  const [tab, setTab] = useState<"PROFILE" | "PASSWORD" | "E2EE">(initialTab);

  // Profile fields
  const [displayName, setDisplayName] = useState(user?.displayName || "");
  const [bio, setBio] = useState(user?.bio || "");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(user?.avatarUrl || null);
  const [primaryLanguage, setPrimaryLanguage] = useState(user?.primaryLanguage || "en");
  const [socialLinks, setSocialLinks] = useState<SocialLinks>(user?.socialLinks || {});

  // Gmail Verification & Change via OTP state
  const [isEditingEmail, setIsEditingEmail] = useState(false);
  const [emailInput, setEmailInput] = useState(user?.email || "");
  const [emailOtpSent, setEmailOtpSent] = useState(false);
  const [emailOtpCode, setEmailOtpCode] = useState("");
  const [emailDevOtpHint, setEmailDevOtpHint] = useState<string | null>(null);
  const [emailLoading, setEmailLoading] = useState(false);

  // Change password fields
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");

  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // E2EE Recovery PIN & Backup state
  const [backupPin, setBackupPin] = useState("");
  const [restorePin, setRestorePin] = useState("");
  const [e2eeLoading, setE2eeLoading] = useState(false);

  useEffect(() => {
    if (isOpen && user) {
      setTab(initialTab);
      setDisplayName(user.displayName || "");
      setBio(user.bio || "");
      setAvatarUrl(user.avatarUrl || null);
      setPrimaryLanguage(user.primaryLanguage || "en");
      setSocialLinks(user.socialLinks || {});
      setIsEditingEmail(false);
      setEmailInput(user.email || "");
      setEmailOtpSent(false);
      setEmailOtpCode("");
      setEmailDevOtpHint(null);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      setBackupPin("");
      setRestorePin("");
      setError(null);
      setSuccess(null);
    }
  }, [isOpen, user, initialTab]);

  if (!isOpen || !user) return null;

  const handleSaveBackupPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    try {
      setE2eeLoading(true);
      await createPinBackup(backupPin);
      setBackupPin("");
      setSuccess("Encrypted private key backup saved with your Recovery PIN!");
    } catch (err: any) {
      setError(err.message || "Failed to save key backup.");
    } finally {
      setE2eeLoading(false);
    }
  };

  const handleRestoreBackupPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    try {
      setE2eeLoading(true);
      await restoreFromPinBackup(restorePin);
      setRestorePin("");
      setSuccess("Encryption keys unlocked & restored! Your encrypted chats are now readable.");
    } catch (err: any) {
      setError(err.message || "Incorrect Recovery PIN or backup unavailable.");
    } finally {
      setE2eeLoading(false);
    }
  };

  const handleGenerateFreshKeys = async () => {
    if (!confirm("Generate a brand-new E2EE keypair for this device? Messages encrypted with an old key require your old backup PIN.")) return;
    setError(null);
    setSuccess(null);
    try {
      setE2eeLoading(true);
      await generateFreshDeviceKeys();
      setSuccess("New E2EE device keypair activated & synced.");
    } catch (err: any) {
      setError(err.message || "Failed to generate E2EE keys.");
    } finally {
      setE2eeLoading(false);
    }
  };

  const handleSendEmailOtp = async () => {
    setError(null);
    setSuccess(null);
    const cleanEmail = emailInput.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      return setError("Please enter a valid Gmail or email address.");
    }
    try {
      setEmailLoading(true);
      const res = await api.users.sendEmailVerificationOtp(cleanEmail);
      setEmailOtpSent(true);
      setEmailDevOtpHint(res.devOtp ? `Test OTP: ${res.devOtp}` : null);
      setSuccess(res.message);
    } catch (err: any) {
      setError(err.message || "Failed to send verification OTP.");
    } finally {
      setEmailLoading(false);
    }
  };

  const handleVerifyEmailOtp = async () => {
    setError(null);
    setSuccess(null);
    const cleanEmail = emailInput.trim().toLowerCase();
    if (emailOtpCode.trim().length !== 6) {
      return setError("Please enter the 6-digit OTP code.");
    }
    try {
      setEmailLoading(true);
      const res = await api.users.verifyAndUpdateEmail(cleanEmail, emailOtpCode.trim());
      if (res.success && res.user) {
        updateUser(res.user);
        setSuccess(res.message || "Gmail verified & saved!");
        setIsEditingEmail(false);
        setEmailOtpSent(false);
        setEmailOtpCode("");
        setEmailDevOtpHint(null);
      }
    } catch (err: any) {
      setError(err.message || "Invalid or expired OTP code.");
    } finally {
      setEmailLoading(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    try {
      setLoading(true);
      const cleanedLinks: SocialLinks = {};
      for (const k of ["instagram", "twitter", "linkedin", "youtube", "github", "website"] as const) {
        const val = socialLinks[k]?.trim();
        if (val) cleanedLinks[k] = val;
      }

      const res = await api.users.updateMe({
        displayName: displayName.trim() || undefined,
        bio: bio.trim() || null,
        avatarUrl,
        primaryLanguage,
        socialLinks: cleanedLinks,
      });
      if (res.success && res.user) {
        updateUser(res.user);
        setSuccess("Profile & settings saved!");
        setTimeout(() => {
          setSuccess(null);
          onClose();
        }, 900);
      }
    } catch (err: any) {
      setError(err.message || "Failed to update profile.");
    } finally {
      setLoading(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!currentPassword) return setError("Enter your current password.");
    if (newPassword.length < 6) return setError("New password must be at least 6 characters.");
    if (newPassword !== confirmNewPassword) return setError("New passwords do not match.");

    try {
      setLoading(true);
      const res = await api.auth.changePassword(currentPassword, newPassword);
      setSuccess(res.message || "Password updated!");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
    } catch (err: any) {
      setError(err.message || "Failed to change password.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-md shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col max-h-[90dvh] animate-scaleIn"
      >
        {/* Header + Tabs */}
        <div className="shrink-0 p-4 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center space-x-1.5">
            <button
              type="button"
              onClick={() => {
                setTab("PROFILE");
                setError(null);
                setSuccess(null);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-colors ${
                tab === "PROFILE"
                  ? "bg-emerald-600 text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
              }`}
            >
              <User className="w-3.5 h-3.5" />
              <span>Profile & Settings</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab("PASSWORD");
                setError(null);
                setSuccess(null);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-colors ${
                tab === "PASSWORD"
                  ? "bg-emerald-600 text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Password</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setTab("E2EE");
                setError(null);
                setSuccess(null);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-colors ${
                tab === "E2EE"
                  ? "bg-emerald-600 text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>E2EE Keys</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1 space-y-4">
          {error && (
            <div className="p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-red-600 dark:text-red-300 text-xs rounded-xl">
              {error}
            </div>
          )}
          {success && (
            <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs rounded-xl flex items-center space-x-2">
              <Check className="w-4 h-4" />
              <span>{success}</span>
            </div>
          )}

          {tab === "PROFILE" ? (
            <form onSubmit={handleSaveProfile} className="space-y-4">
              <div className="text-center py-1">
                <UserAvatar
                  name={displayName || user.displayName}
                  username={user.username}
                  avatarUrl={avatarUrl}
                  size="xl"
                  className="mx-auto ring-4 ring-emerald-500/20 rounded-3xl"
                />
                <p className="text-xs text-slate-400 mt-2">@{user.username}</p>
              </div>

              {/* Gmail Verify / Change via OTP Box */}
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center space-x-1.5">
                      <Mail className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span className="text-xs font-bold text-slate-700 dark:text-slate-200">Gmail / Email</span>
                      {user.email && user.isVerified ? (
                        <span className="inline-flex items-center space-x-0.5 px-1.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold">
                          <ShieldCheck className="w-3 h-3" />
                          <span>Verified</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center space-x-0.5 px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                          <AlertCircle className="w-3 h-3" />
                          <span>{user.email ? "Not Verified" : "No Gmail"}</span>
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {user.email || "Add your Gmail to verify & recover your account"}
                    </p>
                  </div>

                  {!isEditingEmail && (
                    <button
                      type="button"
                      onClick={() => {
                        setEmailInput(user.email || "");
                        setEmailOtpSent(false);
                        setEmailOtpCode("");
                        setEmailDevOtpHint(null);
                        setIsEditingEmail(true);
                      }}
                      className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold shrink-0 transition-colors"
                    >
                      {!user.email ? "Add & Verify" : !user.isVerified ? "Verify / Change" : "Change Gmail"}
                    </button>
                  )}
                </div>

                {isEditingEmail && (
                  <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-700">
                    <div className="flex items-center space-x-2">
                      <input
                        type="email"
                        value={emailInput}
                        disabled={emailOtpSent}
                        onChange={(e) => setEmailInput(e.target.value)}
                        placeholder="yourname@gmail.com"
                        className="flex-1 min-w-0 px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-70"
                      />
                      {!emailOtpSent ? (
                        <button
                          type="button"
                          onClick={handleSendEmailOtp}
                          disabled={emailLoading}
                          className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0 disabled:opacity-50"
                        >
                          {emailLoading ? "Sending..." : "Send OTP"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEmailOtpSent(false);
                            setEmailOtpCode("");
                            setEmailDevOtpHint(null);
                          }}
                          className="px-2.5 py-2 rounded-xl bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold shrink-0"
                        >
                          Edit
                        </button>
                      )}
                    </div>

                    {emailOtpSent && (
                      <div className="space-y-2">
                        {emailDevOtpHint && (
                          <div className="px-2.5 py-1.5 bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800 rounded-lg text-[11px] text-amber-800 dark:text-amber-300 flex items-center justify-between">
                            <span>{emailDevOtpHint}</span>
                            <button
                              type="button"
                              onClick={() => setEmailOtpCode(emailDevOtpHint.replace(/\D/g, ""))}
                              className="underline font-bold"
                            >
                              Auto-fill
                            </button>
                          </div>
                        )}
                        <div className="flex items-center space-x-2">
                          <input
                            type="text"
                            maxLength={6}
                            value={emailOtpCode}
                            onChange={(e) => setEmailOtpCode(e.target.value.replace(/\D/g, ""))}
                            placeholder="6-digit OTP"
                            className="flex-1 min-w-0 px-3 py-2 text-center tracking-widest font-bold text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                          />
                          <button
                            type="button"
                            onClick={handleVerifyEmailOtp}
                            disabled={emailLoading || emailOtpCode.length !== 6}
                            className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0 disabled:opacity-50"
                          >
                            {emailLoading ? "Verifying..." : "Verify"}
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setIsEditingEmail(false);
                          setEmailOtpSent(false);
                          setEmailOtpCode("");
                          setEmailDevOtpHint(null);
                        }}
                        className="text-[11px] text-slate-400 hover:text-slate-600"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Avatar Picker */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                    Choose DP Avatar
                  </label>
                  {avatarUrl && (
                    <button
                      type="button"
                      onClick={() => setAvatarUrl(null)}
                      className="text-[11px] text-slate-400 hover:text-emerald-600 flex items-center space-x-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reset</span>
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-6 gap-2 p-2.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 max-h-36 overflow-y-auto">
                  {AVATAR_PRESETS.map((av) => {
                    const selected = avatarUrl === av.id;
                    return (
                      <button
                        key={av.id}
                        type="button"
                        onClick={() => setAvatarUrl(av.id)}
                        title={av.label}
                        className={`aspect-square rounded-2xl bg-gradient-to-tr ${av.bg} flex items-center justify-center text-xl transition-transform hover:scale-105 ${
                          selected
                            ? "ring-3 ring-emerald-500 ring-offset-2 dark:ring-offset-slate-900 scale-105 shadow-md"
                            : "opacity-85 hover:opacity-100"
                        }`}
                      >
                        <span>{av.emoji}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Display Name
                </label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your full name"
                  className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  About / Bio
                </label>
                <textarea
                  rows={2}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Available, at work, in a meeting..."
                  className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {/* Primary Language */}
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1 flex items-center space-x-1.5">
                  <Languages className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Primary Language (For Chat Translation)</span>
                </label>
                <select
                  value={primaryLanguage}
                  onChange={(e) => setPrimaryLanguage(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  {TARGET_LANGUAGES.filter((l) => l.code !== "ORIGINAL").map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Social Media Links */}
              <div className="space-y-2 pt-1">
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center space-x-1.5">
                  <Link2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Social Media Links (Visible on your profile)</span>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {(
                    [
                      { key: "instagram", label: "Instagram URL / @handle" },
                      { key: "twitter", label: "X / Twitter URL" },
                      { key: "linkedin", label: "LinkedIn URL" },
                      { key: "youtube", label: "YouTube URL" },
                      { key: "github", label: "GitHub URL" },
                      { key: "website", label: "Website URL" },
                    ] as const
                  ).map((item) => (
                    <input
                      key={item.key}
                      type="text"
                      value={socialLinks[item.key] || ""}
                      onChange={(e) =>
                        setSocialLinks((prev) => ({ ...prev, [item.key]: e.target.value }))
                      }
                      placeholder={item.label}
                      className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                  ))}
                </div>
              </div>

              <div className="pt-2 flex justify-end space-x-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl font-medium"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="px-5 py-2 text-sm bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-medium disabled:opacity-50 transition-colors shadow-sm flex items-center space-x-1.5"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  <span>{loading ? "Saving..." : "Save Changes"}</span>
                </button>
              </div>
            </form>
          ) : tab === "PASSWORD" ? (
            /* Change Password Tab */
            <form onSubmit={handleChangePassword} className="space-y-4 py-2">
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Current Password
                </label>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Enter current password"
                  className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  New Password (min. 6 characters)
                </label>
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Enter new password"
                  className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Confirm New Password
                </label>
                <input
                  type="password"
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  className="w-full px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold disabled:opacity-50 shadow-sm"
              >
                {loading ? "Updating..." : "Update Password"}
              </button>
            </form>
          ) : (
            /* E2EE Keys & Encrypted Backup PIN Tab */
            <div className="space-y-4 py-1">
              <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center space-x-1.5">
                    <ShieldCheck className={`w-4 h-4 ${myKeys ? "text-emerald-600" : "text-amber-500"}`} />
                    <span>{myKeys ? "E2EE Active on This Device" : "Key Restore Required"}</span>
                  </span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300">
                    v{myKeys?.keyVersion || user.e2eeKeyVersion || 1}
                  </span>
                </div>
                {fingerprint ? (
                  <div className="pt-1">
                    <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center space-x-1">
                      <Fingerprint className="w-3 h-3 text-emerald-600" />
                      <span>Device Key Fingerprint</span>
                    </span>
                    <p className="font-mono text-xs font-bold text-slate-700 dark:text-slate-200 mt-0.5">
                      {fingerprint}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-amber-700 dark:text-amber-300 leading-relaxed">
                    You signed in on a new browser or cleared storage. Enter your Recovery PIN below to unlock old encrypted messages.
                  </p>
                )}
              </div>

              {(needsBackupRestore || hasBackup) && (
                <form
                  onSubmit={handleRestoreBackupPin}
                  className="p-3.5 rounded-2xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-2.5"
                >
                  <div className="flex items-center space-x-1.5 text-xs font-bold text-amber-900 dark:text-amber-200">
                    <KeyRound className="w-3.5 h-3.5 text-amber-600" />
                    <span>Unlock Keys from Cloud Backup</span>
                  </div>
                  <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80 leading-relaxed">
                    Enter your Recovery PIN to decrypt your saved private key on this browser (PIN never leaves your device).
                  </p>
                  <div className="flex items-center space-x-2">
                    <input
                      type="password"
                      value={restorePin}
                      onChange={(e) => setRestorePin(e.target.value)}
                      placeholder="Enter Recovery PIN"
                      className="flex-1 min-w-0 px-3 py-2 text-xs rounded-xl border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <button
                      type="submit"
                      disabled={e2eeLoading || restorePin.trim().length < 4}
                      className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shrink-0 disabled:opacity-50"
                    >
                      {e2eeLoading ? "Unlocking..." : "Restore"}
                    </button>
                  </div>
                </form>
              )}

              {myKeys && (
                <form
                  onSubmit={handleSaveBackupPin}
                  className="p-3.5 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 space-y-2.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-emerald-900 dark:text-emerald-200 flex items-center space-x-1.5">
                      <Lock className="w-3.5 h-3.5 text-emerald-600" />
                      <span>{hasBackup ? "Update Encrypted PIN Backup" : "Create Encrypted PIN Backup"}</span>
                    </span>
                    {hasBackup && (
                      <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                        Backed up ✓
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                    Protects your E2EE private key with PBKDF2 + AES-256-GCM so you can recover encrypted chats if you switch phones.
                  </p>
                  <div className="flex items-center space-x-2">
                    <input
                      type="password"
                      value={backupPin}
                      onChange={(e) => setBackupPin(e.target.value)}
                      placeholder="Set 4+ char Recovery PIN"
                      className="flex-1 min-w-0 px-3 py-2 text-xs rounded-xl border border-emerald-300 dark:border-emerald-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="submit"
                      disabled={e2eeLoading || backupPin.trim().length < 4}
                      className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shrink-0 disabled:opacity-50"
                    >
                      {e2eeLoading ? "Saving..." : "Save Backup"}
                    </button>
                  </div>
                </form>
              )}

              <div className="pt-1 flex items-center justify-between border-t border-slate-100 dark:border-slate-800">
                <span className="text-[11px] text-slate-400">Need new keys on this device?</span>
                <button
                  type="button"
                  onClick={handleGenerateFreshKeys}
                  disabled={e2eeLoading}
                  className="text-xs font-semibold text-red-600 dark:text-red-400 hover:underline flex items-center space-x-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Reset Device Keys</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
