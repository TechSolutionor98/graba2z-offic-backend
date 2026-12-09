import express from "express"
import { translateText } from "../utils/translateWithFallback.js"

/**
 * Translation for the storefront.
 *
 * The browser used to call the model service on its own subdomain directly.
 * That service is one box with one job, so whenever it was down -- or, as
 * happened here, simply had no DNS record -- the Arabic site quietly served
 * English, because a failed translation falls back to the original text.
 *
 * The API has had a working fallback all along (our model first, then Bing) and
 * every server-rendered field already used it. This exposes that same path over
 * HTTP, speaking exactly the contract the model service spoke, so the browser
 * gets the fallback too and the subdomain stops being a single point of failure.
 *
 * Results are cached here, not only in the browser: the SEO blocks, category
 * names and button labels are identical for every visitor, so the first request
 * of the day pays for a string and the rest are free.
 */
const router = express.Router()

// Bing is a courtesy, not a contract -- it is the public endpoint, not a paid
// key. Translating a page is a few dozen short strings; anything far above that
// is somebody using us as their own translation API.
const RATE_LIMIT_WINDOW_MS = 60_000
const RATE_LIMIT_MAX_TEXTS = 600
const MAX_TEXTS_PER_REQUEST = 100
const MAX_TEXT_LENGTH = 2000
const CONCURRENCY = 6
const CACHE_MAX_ENTRIES = 20_000

const cache = new Map()

const cacheGet = (key) => {
  if (!cache.has(key)) return undefined
  // Re-insert so the Map's insertion order doubles as a recency order and the
  // eviction below drops the least recently used rather than the oldest.
  const value = cache.get(key)
  cache.delete(key)
  cache.set(key, value)
  return value
}

const cacheSet = (key, value) => {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  if (cache.size > CACHE_MAX_ENTRIES) {
    cache.delete(cache.keys().next().value)
  }
}

const buckets = new Map()

const overRateLimit = (ip, cost) => {
  const now = Date.now()
  const bucket = buckets.get(ip)
  if (!bucket || now > bucket.resetAt) {
    buckets.set(ip, { used: cost, resetAt: now + RATE_LIMIT_WINDOW_MS })
    // Sweep expired buckets occasionally so this Map cannot grow without bound.
    if (buckets.size > 5000) {
      for (const [key, value] of buckets) if (now > value.resetAt) buckets.delete(key)
    }
    return false
  }
  bucket.used += cost
  return bucket.used > RATE_LIMIT_MAX_TEXTS
}

/** Nothing to translate in "4K", "USB-C 3.2" or "—": letters are the test. */
const isTranslatable = (text) =>
  typeof text === "string" &&
  text.trim().length > 0 &&
  text.length <= MAX_TEXT_LENGTH &&
  /\p{L}{2,}/u.test(text)

/**
 * Translate a list, in parallel but only a few at a time.
 *
 * Unlimited parallelism is what gets an IP blocked by Bing, and it would also
 * open 60 sockets for one page load. Duplicates are collapsed first: the same
 * label usually appears several times in one batch.
 */
const translateAll = async (texts, to) => {
  const results = new Array(texts.length).fill("")
  const pending = new Map() // text -> indexes waiting on it

  texts.forEach((text, index) => {
    if (!isTranslatable(text)) return
    const key = `${to}:${text}`
    const hit = cacheGet(key)
    if (hit !== undefined) {
      results[index] = hit
      return
    }
    if (pending.has(text)) pending.get(text).push(index)
    else pending.set(text, [index])
  })

  const jobs = Array.from(pending.keys())
  let cursor = 0

  const worker = async () => {
    while (cursor < jobs.length) {
      const text = jobs[cursor++]
      const translated = await translateText(text, to)
      if (translated) {
        cacheSet(`${to}:${text}`, translated)
        for (const index of pending.get(text)) results[index] = translated
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker))
  return results
}

const handle = (to) => async (req, res) => {
  try {
    const { text, texts } = req.body || {}

    if (typeof text === "string") {
      if (overRateLimit(req.ip, 1)) {
        return res.status(429).json({ success: false, error: "Too many translation requests" })
      }
      const [translation] = await translateAll([text], to)
      return res.json({ success: true, translation })
    }

    if (Array.isArray(texts)) {
      if (texts.length > MAX_TEXTS_PER_REQUEST) {
        return res
          .status(400)
          .json({ success: false, error: `At most ${MAX_TEXTS_PER_REQUEST} texts per request` })
      }
      if (overRateLimit(req.ip, texts.length)) {
        return res.status(429).json({ success: false, error: "Too many translation requests" })
      }
      const translations = await translateAll(texts, to)
      return res.json({ success: true, translations })
    }

    return res.status(400).json({ success: false, error: "No text provided" })
  } catch (error) {
    console.error("Translation route error:", error.message)
    // Deliberately not 503: the client treats that as "the model is warming up"
    // and queues a retry, and there is nothing here that warms up.
    return res.status(500).json({ success: false, error: "Translation failed" })
  }
}

router.post("/en-ar", handle("ar"))
router.post("/ar-en", handle("en"))

router.get("/health", (req, res) =>
  res.json({ success: true, status: "ok", cached: cache.size }),
)

export default router
