"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, X } from "lucide-react";
import { SignedOut, SignInButton } from "@/components/account/SignIn";
import { allowance, lookUp, resetTime, type Left } from "@/lib/allowance";
import { askForKey, canConnect, connect, KEY_SHAPE, setOwnKey, useOwnKey } from "@/lib/own-key";

const KEYS_PAGE = "https://openrouter.ai/settings/keys";

/** "Your AI key": connect a free OpenRouter account, or paste a key. Opened from Settings and wherever a key is missing. */
export function AiKeyModal() {
  const key = useOwnKey((s) => s.key);
  const onClose = () => askForKey(false);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      askForKey(false);
    };
    window.addEventListener("keydown", esc);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", esc);
      document.body.style.overflow = prev;
    };
  }, []);

  return createPortal(
    <div className="fixed inset-0 z-[80]" role="presentation">
      <div className="absolute inset-0 bg-scrim backdrop-blur-[2px]" style={{ animation: "fade 0.2s both" }} onClick={onClose} />
      <section role="dialog" aria-modal aria-label="Your AI key" className="add-panel">
        <header className="flex items-center justify-between gap-3">
          <p className="text-[14px] font-medium text-ink">Your AI key</p>
          <button type="button" aria-label="Close" data-tip="Close" data-tip-kbd="Esc" onClick={onClose} className="grid size-9 shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:bg-sunk hover:text-ink [@media(pointer:coarse)]:size-10">
            <X size={17} />
          </button>
        </header>
        {key ? <Connected /> : <Connect />}
      </section>
    </div>,
    document.body
  );
}

function Connected() {
  const [left, setLeft] = useState<Left | null>(null);
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    let on = true;
    const key = useOwnKey.getState().key;
    // null: OpenRouter doesn't know the key any more. Not reachable is something else.
    if (key) lookUp(key).then((k) => on && setRefused(k === null), () => {});
    void allowance(true).then((l) => on && setLeft(l));
    return () => {
      on = false;
    };
  }, []);
  return (
    <div className="mt-4">
      <p className="text-[19px] font-bold leading-tight tracking-[-0.015em] text-ink">{refused ? "OpenRouter doesn't accept this key" : "Connected to OpenRouter"}</p>
      <p className="mt-2 text-[13.5px] leading-[1.5] text-ink-2" aria-live="polite">
        {refused ? "It was switched off or deleted there. Remove it here, then connect again." : left ? `${left.remaining} of ${left.limit} free requests left today. The day starts over at ${resetTime(left.resetAt)}.` : "Checking what is left today…"}
      </p>
      <p className="mt-2 text-[13px] leading-[1.5] text-ink-3">
        A new book uses about 10 of them, and each question uses one. Boss keeps a few back for your questions. Listening with the Edge voices uses none.
      </p>
      <button type="button" onClick={() => setOwnKey(null)} className="mt-5 rounded-full bg-sunk px-3.5 py-2 text-[13px] font-medium text-ink-2 transition-colors hover:text-ink [@media(pointer:coarse)]:min-h-10">
        Remove from this device
      </button>
    </div>
  );
}

function Connect() {
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const easy = canConnect();

  const save = async () => {
    const key = pasted.trim();
    if (!KEY_SHAPE.test(key)) return setErr("An OpenRouter key starts with sk-or-.");
    setBusy(true);
    setErr(null);
    try {
      if (await lookUp(key)) setOwnKey(key);
      else setErr("OpenRouter doesn't accept this key.");
    } catch {
      setErr("Could not reach OpenRouter. Try again.");
    }
    setBusy(false);
  };

  return (
    <div className="mt-4">
      <p className="text-[19px] font-bold leading-tight tracking-[-0.015em] text-ink">Use Boss with your own free key</p>
      <p className="mt-2 text-[13.5px] leading-[1.5] text-ink-2">
        Answers, sorting and tidying up books run on free models at OpenRouter. A free account there gets 50 requests a day: about three new books and ten questions. It never costs you anything.
      </p>
      {easy && (
        <button
          type="button"
          className="add-btn mt-4"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            connect().catch(() => {
              setBusy(false);
              setErr("Could not open OpenRouter. Paste a key instead.");
            });
          }}
        >
          {busy && <Loader2 size={14} className="animate-spin" />}
          Connect OpenRouter
        </button>
      )}
      <form
        className="mt-5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label htmlFor="or-key" className="block text-[13px] text-ink-3">
          {easy ? "Or paste a key from " : "Make a key at "}
          <a href={KEYS_PAGE} target="_blank" rel="noreferrer" className="text-ink underline decoration-rule-strong underline-offset-4">
            openrouter.ai/settings/keys
          </a>
          {easy ? "" : " and paste it here"}
        </label>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            id="or-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            placeholder="sk-or-…"
            className="h-10 min-w-0 flex-1 rounded-[10px] border border-rule bg-bg px-3 text-[16px] text-ink outline-none focus:border-rule-strong"
          />
          <button type="submit" disabled={busy || !pasted.trim()} className="add-btn">
            Save
          </button>
        </div>
      </form>
      {err && (
        <p role="alert" className="mt-3 text-[13px] text-rubric-text">
          {err}
        </p>
      )}
      <p className="mt-4 text-[12.5px] leading-[1.5] text-ink-3">The key stays on this device. Boss passes it to OpenRouter with each request and never stores it.</p>
    </div>
  );
}

/** Beside a "needs a key" message: the two ways on. */
export function KeyHere({ className = "" }: { className?: string }) {
  const key = useOwnKey((s) => s.key);
  const btn = "inline-flex h-8 items-center rounded-full px-3.5 text-[12.5px] font-medium transition-transform active:scale-[0.97] [@media(pointer:coarse)]:h-10";
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <button type="button" onClick={() => askForKey()} className={`${btn} bg-ink text-bg`}>
        {key ? "Your AI key" : "Use your own free key"}
      </button>
      {!key && (
        <SignedOut>
          <SignInButton>
            <button type="button" className={`${btn} bg-sunk text-ink-2`}>
              Sign in
            </button>
          </SignInButton>
        </SignedOut>
      )}
    </div>
  );
}
