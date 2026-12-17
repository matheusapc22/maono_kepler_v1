import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { scheduleNoticeExpiry, type MapSaveNoticeData } from "./map-save-feedback";
import "./map-save-notice.css";

export default function MapSaveNotice({ notice }: { notice: MapSaveNoticeData }) {
  // Identity distinguishes consecutive operations even when their text is identical.
  const [expired, setExpired] = useState<MapSaveNoticeData | null>(null);
  useEffect(() => scheduleNoticeExpiry(notice, setExpired), [notice]);
  if (expired === notice || typeof document === "undefined") return null;

  const error = notice.tone === "error";
  return createPortal(
    <div
      className="maono-map-save-notice"
      data-maono-save-notice={notice.tone}
      data-maono-no-preview="true"
      role={error ? "alert" : "status"}
      aria-atomic="true"
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="9" />
        <path d={error ? "M12 7v5m0 4h.01" : "m8 12 3 3 5-6"} />
      </svg>
      <span>{notice.message}</span>
    </div>,
    document.body,
  );
}
