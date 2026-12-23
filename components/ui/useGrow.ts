"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Draw a long list a screenful at a time: `count` items now, more as the end of what is drawn comes
 * within two screens. Put `end` on an element after the last item. Starts over when `key` changes.
 */
export function useGrow(total: number, first = 10, step = 24, key: unknown = null) {
  const [grown, setGrown] = useState({ key, count: first });
  const count = Math.min(total, grown.key === key ? grown.count : first);
  const io = useRef<IntersectionObserver | null>(null);
  const more = count < total;
  const end = useCallback(
    (el: HTMLElement | null) => {
      io.current?.disconnect();
      io.current = null;
      if (!el || !more) return;
      io.current = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setGrown({ key, count: count + step }), { rootMargin: "200% 0px" });
      io.current.observe(el);
    },
    [more, count, step, key]
  );
  useEffect(() => () => io.current?.disconnect(), []);
  return { count, end, more };
}
