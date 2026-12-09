import React, { useEffect, useState } from "react";
import { Attachment, Message } from "../types";
import { getFullUrl } from "../api/client";
import { decryptAttachmentToBlobUrl, E2eeFileSecret } from "../utils/e2ee";
import { Download, FileText, Lock } from "lucide-react";

interface EncryptedAttachmentProps {
  attachment: Attachment;
  secret?: E2eeFileSecret;
  messageType: Message["type"];
  isMe: boolean;
  onImageClick?: (resolvedUrl: string) => void;
}

export const EncryptedAttachment: React.FC<EncryptedAttachmentProps> = ({
  attachment,
  secret,
  messageType,
  isMe,
  onImageClick,
}) => {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() =>
    secret ? null : getFullUrl(attachment.storagePath)
  );
  const [failed, setFailed] = useState(false);

  const mime = secret?.mimeType || attachment.mimeType || "application/octet-stream";
  const displayName = secret?.originalName || attachment.originalName;
  const displaySize = secret?.sizeBytes ?? attachment.sizeBytes;

  useEffect(() => {
    let active = true;
    if (!secret) {
      setResolvedUrl(getFullUrl(attachment.storagePath));
      setFailed(false);
      return;
    }
    setFailed(false);
    decryptAttachmentToBlobUrl(getFullUrl(attachment.storagePath), secret)
      .then((url) => {
        if (active) setResolvedUrl(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [attachment.storagePath, secret?.ivB64, secret?.keyB64]);

  const isImg = mime.startsWith("image/");
  const isVideo = mime.startsWith("video/");
  const isAudio = mime.startsWith("audio/") || messageType === "VOICE";

  if (failed) {
    return (
      <div className="mb-2 px-3 py-2 rounded-xl bg-black/15 text-xs flex items-center space-x-1.5 opacity-80">
        <Lock className="w-3.5 h-3.5 shrink-0" />
        <span>Unable to decrypt media</span>
      </div>
    );
  }

  if (!resolvedUrl) {
    return (
      <div className="mb-2 px-3 py-2 rounded-xl bg-black/10 text-xs flex items-center space-x-1.5 animate-pulse">
        <Lock className="w-3.5 h-3.5 shrink-0" />
        <span>Decrypting media...</span>
      </div>
    );
  }

  if (isImg) {
    return (
      <div className="mb-2">
        <img
          src={resolvedUrl}
          alt={displayName}
          className="rounded-xl max-h-64 w-auto object-cover cursor-pointer hover:opacity-95 transition-opacity"
          onClick={(e) => {
            e.stopPropagation();
            onImageClick?.(resolvedUrl);
          }}
        />
      </div>
    );
  }

  if (isVideo) {
    return (
      <div className="mb-2" onClick={(e) => e.stopPropagation()}>
        <video src={resolvedUrl} controls className="rounded-xl max-h-64 w-full bg-black" />
      </div>
    );
  }

  if (isAudio) {
    return (
      <div className="mb-2" onClick={(e) => e.stopPropagation()}>
        <audio src={resolvedUrl} controls className="w-full max-w-[240px] h-10" />
      </div>
    );
  }

  return (
    <div className="mb-2" onClick={(e) => e.stopPropagation()}>
      <a
        href={resolvedUrl}
        download={displayName}
        target="_blank"
        rel="noreferrer"
        className={`flex items-center space-x-2 p-2.5 rounded-xl border ${
          isMe
            ? "bg-black/20 border-white/20 text-white"
            : "bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100"
        } hover:opacity-90`}
      >
        <FileText className="w-5 h-5 shrink-0" />
        <div className="min-w-0 flex-1 text-xs">
          <p className="font-semibold truncate">{displayName}</p>
          <p className="opacity-75 text-[10px]">{(displaySize / 1024).toFixed(1)} KB</p>
        </div>
        <Download className="w-4 h-4 shrink-0 opacity-75" />
      </a>
    </div>
  );
};
