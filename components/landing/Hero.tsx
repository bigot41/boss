import type { ReactNode } from "react";

/** First run: what Boss is for, in two short lines, and the place to start. */
export function Hero({ children }: { children: ReactNode }) {
  return (
    <section className="mx-auto w-full max-w-[1180px] px-5 pb-12 pt-[clamp(28px,8vh,88px)] sm:px-8 sm:pb-16">
      <h1 className="shout text-[clamp(44px,12.5vw,128px)]">
        <span className="block">Stuck on a line?</span>
        <span className="block">Ask Boss.</span>
      </h1>
      <p className="mt-5 max-w-[34ch] text-[17px] leading-[1.45] sm:text-[19px]">Add anything you want to read. Select a line you don&rsquo;t get, and the answer sits beside it.</p>
      <div className="mt-8 max-w-[640px]">{children}</div>
    </section>
  );
}
