import crypto from "crypto"

/**
 * The WhatsApp gateway (Tech Watsapi), used to deliver sign-up codes.
 *
 * One rule worth knowing before changing anything here: the gateway refuses to
 * send the same `reference` to the same number twice inside 24 hours, and
 * answers 200 with `duplicate: true` instead. That is right for a receipt and
 * completely wrong for a verification code -- a customer who asked for a new
 * code would get a cheerful success and no message. So every send gets a
 * reference of its own. See `buildReference` below.
 */

const API_URL = (process.env.WHATSAPP_API_URL || "https://wamarketing.techatooz.com/api/v1").replace(/\/+$/, "")
const API_KEY = process.env.WHATSAPP_API_KEY || ""
const TIMEOUT_MS = Number(process.env.WHATSAPP_TIMEOUT_MS || 15000)

export const whatsappIsConfigured = () => Boolean(API_KEY)

// Unique per send, so the 24-hour duplicate rule can never swallow a resend,
// while still giving us something to look the message up by in the request log.
const buildReference = (prefix) => `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`

// What the customer should be told, per gateway error code. Anything not listed
// is somebody else's problem to read in the logs, not the customer's to decode.
const CUSTOMER_MESSAGE = {
  invalid_phone: "That phone number doesn't look right. Use the full number including the country code.",
  not_on_whatsapp: "That number isn't on WhatsApp. Enter the number you use for WhatsApp.",
  opted_out: "This number has opted out of our WhatsApp messages. Reply START on WhatsApp, or use a different number.",
  rate_limited: "Too many requests just now. Please wait a moment and try again.",
  daily_limit: "We've hit today's message limit. Please try again later or contact support.",
  queue_full: "Our messaging queue is full right now. Please try again in a few minutes.",
  number_not_connected: "WhatsApp sending is temporarily unavailable. Please try again shortly.",
  no_api_number: "WhatsApp sending is temporarily unavailable. Please try again shortly.",
}

export class WhatsAppError extends Error {
  constructor(code, message, { status = 502, customerMessage } = {}) {
    super(message)
    this.name = "WhatsAppError"
    this.code = code
    this.status = status
    this.customerMessage = customerMessage || CUSTOMER_MESSAGE[code] || "We couldn't send the WhatsApp message. Please try again."
  }
}

/**
 * Send a WhatsApp text message.
 *
 * @param {object}  args
 * @param {string}  args.to         international number, digits only: "971501234567"
 * @param {string}  args.text       message body
 * @param {string} [args.referencePrefix]
 * @param {string} [args.name]      saved on the contact if it has none yet
 * @returns {Promise<{id: string, status: string, queued: boolean, estimatedSendAt: string|null, queuePosition: number|null}>}
 */
export const sendWhatsAppMessage = async ({ to, text, referencePrefix = "msg", name }) => {
  if (!API_KEY) {
    throw new WhatsAppError("not_configured", "WHATSAPP_API_KEY is not set", { status: 503 })
  }

  // Every outbound call on this box carries a deadline. A gateway that accepts
  // the connection and then goes quiet would otherwise hold an Express request
  // -- and a Mongo connection with it -- open indefinitely.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)

  let response
  let body
  try {
    response = await fetch(`${API_URL}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to,
        text,
        reference: buildReference(referencePrefix),
        ...(name ? { name } : {}),
      }),
      signal: controller.signal,
    })
    body = await response.json().catch(() => ({}))
  } catch (err) {
    if (err.name === "AbortError") {
      throw new WhatsAppError("timeout", `WhatsApp gateway did not answer within ${TIMEOUT_MS}ms`, { status: 504 })
    }
    throw new WhatsAppError("network_error", `WhatsApp gateway unreachable: ${err.message}`)
  } finally {
    clearTimeout(timer)
  }

  if (!response.ok) {
    const code = body?.error?.code || "send_failed"
    // A 4xx from the gateway is about the request we sent -- a bad number, a
    // number not on WhatsApp, one that opted out. Reporting those as 502 would
    // tell the caller our side broke and that retrying might help, when the
    // only thing that helps is a different number.
    const status = response.status >= 400 && response.status < 500 ? response.status : 502
    throw new WhatsAppError(code, body?.error?.message || `WhatsApp gateway returned ${response.status}`, { status })
  }

  // 202 means accepted but waiting its turn behind the per-minute sending
  // limit. The message is real and will go out; the caller needs to know so it
  // can say "on its way" rather than "sent" and set the retry clock sensibly.
  const queued = body?.status === "queued"
  return {
    id: body?.id || null,
    status: body?.status || "sent",
    queued,
    queuePosition: body?.queue?.position ?? null,
    estimatedSendAt: body?.queue?.estimated_send_at || null,
    duplicate: Boolean(body?.duplicate),
  }
}

/** The six-digit sign-up code, as the customer reads it on their phone. */
export const sendPhoneVerificationCode = async ({ to, code, name }) => {
  const brand = process.env.BRAND_NAME || "Grabatoz"
  const text =
    `*${code}* is your ${brand} verification code.\n\n` +
    `It expires in 10 minutes. If you didn't ask to verify this number, you can ignore this message.\n\n` +
    `_Never share this code with anyone._`
  return sendWhatsAppMessage({ to, text, name, referencePrefix: "otp" })
}
