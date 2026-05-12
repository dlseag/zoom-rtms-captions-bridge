/**
 * Infer is_final for RTMS transcript chunks (Zoom often sends plain strings).
 * Extracted from v4 rtms-server for unit testing.
 */

export function inferCaptionIsFinalHeuristic(displayText, minFinalChars) {
  const t = String(displayText || "").trim();
  if (!t) return true;
  const last = t.slice(-1);
  if (".?!。？！".includes(last)) return true;
  if (t.length >= minFinalChars) return true;
  return false;
}

/** Prefer SDK JSON flags when present; else heuristic on display text. */
export function inferCaptionFinalFromRtms(parsed, displayText, minFinalChars) {
  if (parsed && typeof parsed === "object") {
    const v = parsed.is_final ?? parsed.isFinal ?? parsed.final;
    if (typeof v === "boolean") return v;
    if (v === 1) return true;
    if (v === 0) return false;
    if (typeof v === "string") {
      const s = v.toLowerCase();
      if (s === "true" || s === "final") return true;
      if (s === "false" || s === "interim" || s === "partial") return false;
    }
    const typ = String(parsed.type || parsed.status || parsed.event || "").toLowerCase();
    if (typ.includes("final")) return true;
    if (typ.includes("interim") || typ.includes("partial")) return false;
  }
  return inferCaptionIsFinalHeuristic(displayText, minFinalChars);
}

export function getMinFinalCharsFromEnv() {
  return Math.max(
    8,
    parseInt(process.env.RTMS_CAPTION_MIN_FINAL_CHARS || "24", 10) || 24,
  );
}
