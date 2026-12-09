import React from "react";
import { X, Lock, ShieldCheck, ShieldAlert, Key, Fingerprint } from "lucide-react";

interface E2EEModalProps {
  isOpen: boolean;
  onClose: () => void;
  peerName: string;
  isActive?: boolean;
  safetyNumber?: string;
  myFingerprint?: string;
  algorithm?: string;
  statusLabel?: string;
  onOpenSecuritySettings?: () => void;
}

export const E2EEModal: React.FC<E2EEModalProps> = ({
  isOpen,
  onClose,
  peerName,
  isActive = true,
  safetyNumber = "Calculating...",
  myFingerprint,
  algorithm = "ECDH P-256 + HKDF-SHA256 + AES-256-GCM",
  statusLabel = "Cryptographic Session Active",
  onOpenSecuritySettings,
}) => {
  if (!isOpen) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 rounded-3xl w-full max-w-sm shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden text-center p-6 animate-scaleIn"
      >
        <div className="flex justify-between items-center mb-4">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center space-x-1.5">
            <Lock className={`w-4 h-4 ${isActive ? "text-emerald-600" : "text-amber-500"}`} />
            <span>End-to-End Encryption</span>
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          className={`w-16 h-16 rounded-2xl flex items-center justify-center mx-auto mb-3 shadow-inner ${
            isActive
              ? "bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-400"
              : "bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-400"
          }`}
        >
          {isActive ? <ShieldCheck className="w-8 h-8" /> : <ShieldAlert className="w-8 h-8" />}
        </div>

        <h4 className="font-bold text-slate-800 dark:text-slate-100 text-base">
          {isActive ? "Verified Private Session" : "Encryption Key Pending"}
        </h4>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-4 leading-relaxed">
          {isActive ? (
            <>
              Messages, photos, voice notes, and files with <strong>{peerName}</strong> are encrypted inside your browser before leaving your device. The server only stores unreadable ciphertext.
            </>
          ) : (
            <>
              Chats with <strong>{peerName}</strong> will automatically upgrade to zero-knowledge E2EE as soon as all participants finish syncing their device keys.
            </>
          )}
        </p>

        <div className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-2xl p-3.5 mb-3 text-left space-y-2.5">
          <div>
            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1">
              Safety Number Fingerprint (Verify in Person)
            </span>
            <p className="font-mono text-xs font-bold text-slate-700 dark:text-slate-200 tracking-wider leading-relaxed break-words">
              {safetyNumber}
            </p>
          </div>

          {myFingerprint && (
            <div className="pt-2 border-t border-slate-200/80 dark:border-slate-700/80">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider flex items-center space-x-1 mb-0.5">
                <Fingerprint className="w-3 h-3 text-emerald-600" />
                <span>Your Device Key Fingerprint</span>
              </span>
              <p className="font-mono text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                {myFingerprint}
              </p>
            </div>
          )}

          <div
            className={`flex items-center justify-between text-[10px] pt-1 font-medium ${
              isActive ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"
            }`}
          >
            <span className="flex items-center space-x-1">
              <Key className="w-3 h-3 shrink-0" />
              <span>{statusLabel}</span>
            </span>
          </div>
          <p className="text-[10px] text-slate-400 font-mono">{algorithm}</p>
        </div>

        <div className="flex space-x-2">
          {onOpenSecuritySettings && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenSecuritySettings();
              }}
              className="flex-1 py-2.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-semibold transition-colors"
            >
              Key Backup PIN
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold transition-colors"
          >
            Confirm & Close
          </button>
        </div>
      </div>
    </div>
  );
};
