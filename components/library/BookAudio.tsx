"use client";

import { useEffect, useState } from "react";
import { Headphones } from "lucide-react";
import { sure } from "@/lib/question";
import { bookAudio, deleteBookAudio } from "@/lib/audio-cache";

/** Local add-on: how much of this book's read-aloud audio is saved on this device, and a way to clear it. */
export function BookAudio({ id }: { id: string }) {
  const [info, setInfo] = useState<{ clips: number; bytes: number } | null>(null);
  useEffect(() => setInfo(bookAudio(id)), [id]);
  if (!info) return null;
  const mb = info.bytes / 1_048_576;
  return (
    <span className="mt-1 flex items-center gap-1.5 text-[12px] opacity-75">
      <Headphones size={12} />
      {`Audio saved: ${info.clips} clips, ${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`}
      <button
        type="button"
        className="underline underline-offset-2 hover:opacity-100"
        onClick={async () => {
          if (!(await sure({ title: "Delete this book’s audio?", body: "It comes off this device. A copy in Google Drive, if connected, stays.", yes: "Delete", danger: true }))) return;
          void deleteBookAudio(id).then(() => setInfo(null));
        }}
      >
        Delete
      </button>
    </span>
  );
}
