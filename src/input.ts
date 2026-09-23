// T10 key wire (plan 424): literal LOWERCASE "n"/"p" keydown on the NODE-realm window seam — one callback per press with listeners left bound
// (repeatable, no one-shot unbind), every other key inert; NO case folding (the plan carries no case/shift clause for N/P anywhere: 424, T11 item 5).
export function bindKeys(win: EventTarget, handlers: { onNext(): void; onPrev(): void }): void {
  win.addEventListener("keydown", (ev) => {
    if ((ev as KeyboardEvent).ctrlKey === true || (ev as KeyboardEvent).metaKey === true || (ev as KeyboardEvent).altKey === true) return;
    const t = ev.target as { nodeName?: string; isContentEditable?: boolean } | null; if (t && (t.nodeName === "INPUT" || t.nodeName === "TEXTAREA" || t.nodeName === "SELECT" || t.isContentEditable === true)) return;
    const key = (ev as KeyboardEvent).key;
    if (key === "n") handlers.onNext();
    else if (key === "p") handlers.onPrev();
  });
}
