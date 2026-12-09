import axios from "axios"

// The self-hosted Helsinki-NLP model. It is tried first because it is ours: no
// rate limit, no third party, and it is tuned on our own product wording.
const PRIMARY_TRANSLATION_URL =
  process.env.TRANSLATION_PRIMARY_URL || "https://langaimodel.grabatoz.ae/api/translate/en-ar"
const PRIMARY_TRANSLATION_TIMEOUT_MS = Number(process.env.TRANSLATION_TIMEOUT_MS || 4000)
const BING_TRANSLATION_TIMEOUT_MS = Number(process.env.BING_TRANSLATION_TIMEOUT_MS || 5000)
// The first call to Bing in a process is not a translation, it is a handshake:
// the library fetches the translator page and its session token before it can
// ask anything, and that took 12 seconds when this was measured. Charging that
// to the first customer's 5-second budget is why the fallback never once
// succeeded -- it timed out, tripped the cooldown below, and five minutes later
// the next request started another cold handshake and timed out again.
const BING_WARMUP_TIMEOUT_MS = Number(process.env.BING_WARMUP_TIMEOUT_MS || 25000)
const BING_TRANSLATION_COOLDOWN_MS = Number(process.env.BING_TRANSLATION_COOLDOWN_MS || 300000)
const ENABLE_PRIMARY_TRANSLATION = process.env.ENABLE_PRIMARY_TRANSLATION !== "false"
const ENABLE_BING_TRANSLATION_FALLBACK = process.env.ENABLE_BING_TRANSLATION_FALLBACK !== "false"

// Bing refuses anything longer than ~1000 characters. Sending it anyway costs a
// round trip and comes back as a throw, which would trip the cooldown below and
// take every other string down with it.
const BING_MAX_TEXT_LENGTH = 950

let cachedBingTranslate = null
let bingLoaderAttempted = false
let bingUnavailableUntil = 0
let bingWarmup = null

const withTimeout = (promise, ms, timeoutMessage) =>
  Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error(timeoutMessage)), ms)
    }),
  ])

const loadBingTranslate = async () => {
  if (bingLoaderAttempted) return cachedBingTranslate
  bingLoaderAttempted = true

  try {
    const bingModule = await import("bing-translate-api")
    cachedBingTranslate = bingModule?.translate || bingModule?.default?.translate || null
    if (!cachedBingTranslate) {
      console.error("Bing translation fallback unavailable: translate export not found")
    }
  } catch (error) {
    console.error("Bing translation package unavailable:", error.message)
    cachedBingTranslate = null
  }

  return cachedBingTranslate
}

/** The primary service exposes one path per direction; we only ever store the en-ar one. */
const primaryUrlFor = (to) =>
  to === "ar" ? PRIMARY_TRANSLATION_URL : PRIMARY_TRANSLATION_URL.replace("/en-ar", "/ar-en")

/**
 * Translate one string, preferring our own model and falling back to Bing.
 *
 * Returns "" when neither could do it. Callers must treat that as "no
 * translation", never as an empty translation -- writing "" or the English back
 * into a cache is how a page gets stuck in English long after the outage ended.
 *
 * @param to  "ar" or "en"
 */
export const translateText = async (text, to = "ar") => {
  const normalizedText = typeof text === "string" ? text.trim() : ""
  if (!normalizedText) return ""

  if (ENABLE_PRIMARY_TRANSLATION) {
    try {
      const response = await axios.post(
        primaryUrlFor(to),
        { text: normalizedText },
        { timeout: PRIMARY_TRANSLATION_TIMEOUT_MS },
      )
      const translated = response?.data?.translation
      if (typeof translated === "string" && translated.trim()) {
        return translated.trim()
      }
    } catch (error) {
      console.error("Primary translation failed, trying Bing fallback:", error.message)
    }
  }

  if (!ENABLE_BING_TRANSLATION_FALLBACK) return ""
  // Bing has just failed in a way that suggests it will keep failing (blocked,
  // offline, or shape changed). Asking again on every request would add a stall
  // to every page load for nothing.
  if (Date.now() < bingUnavailableUntil) return ""
  if (normalizedText.length > BING_MAX_TEXT_LENGTH) return ""

  const bingTranslate = await loadBingTranslate()
  if (!bingTranslate) {
    bingUnavailableUntil = Date.now() + BING_TRANSLATION_COOLDOWN_MS
    return ""
  }

  if (!(await ensureBingWarm(bingTranslate))) return ""

  try {
    const bingResult = await withTimeout(
      bingTranslate(normalizedText, null, to),
      BING_TRANSLATION_TIMEOUT_MS,
      "Bing translation timeout",
    )
    const translated = bingResult?.translation
    if (typeof translated === "string" && translated.trim()) {
      return translated.trim()
    }
    // Bing answered, just not usefully (symbols, a bare number, a stray emoji).
    // That is this one string's problem, not a reason to stop asking.
    return ""
  } catch (error) {
    // The session can expire or be rejected mid-run. Dropping the warm flag
    // means the next call pays for a fresh handshake instead of inheriting a
    // dead one and failing on every string from here on.
    console.error("Bing fallback translation failed:", error.message)
    bingWarmup = null
    bingUnavailableUntil = Date.now() + BING_TRANSLATION_COOLDOWN_MS
    return ""
  }
}

/**
 * Do the Bing handshake once per process, and make everyone else wait on that
 * one attempt rather than starting their own.
 *
 * This matters more than it looks: a page sends its strings in parallel, so
 * without a single shared promise the first batch would open six cold
 * handshakes at once, which is both slower and the sort of thing that gets an
 * IP throttled.
 *
 * @returns {Promise<boolean>} whether Bing is usable
 */
const ensureBingWarm = (bingTranslate) => {
  if (bingWarmup) return bingWarmup

  bingWarmup = withTimeout(
    bingTranslate("hello", null, "ar"),
    BING_WARMUP_TIMEOUT_MS,
    "Bing warmup timeout",
  )
    .then((result) => {
      const ok = typeof result?.translation === "string" && result.translation.trim() !== ""
      if (!ok) {
        bingWarmup = null
        bingUnavailableUntil = Date.now() + BING_TRANSLATION_COOLDOWN_MS
      }
      return ok
    })
    .catch((error) => {
      console.error("Bing warmup failed:", error.message)
      bingWarmup = null
      bingUnavailableUntil = Date.now() + BING_TRANSLATION_COOLDOWN_MS
      return false
    })

  return bingWarmup
}

/** The long-standing name, kept so the routes that import it are untouched. */
export const translateEnToAr = (text) => translateText(text, "ar")

export default {
  translateText,
  translateEnToAr,
}
