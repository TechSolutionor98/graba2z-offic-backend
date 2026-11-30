/**
 * Phone numbers, in the one shape the WhatsApp gateway accepts.
 *
 * The gateway wants digits only, with the country code and no leading zero:
 * "971501234567". It rejects anything else with `invalid_phone`, so a number
 * is put into that shape here, once, before it is stored -- not at the point
 * it is sent. A number that reaches the database already normalised can be
 * compared, deduplicated and messaged without every caller repeating this.
 */

// The countries the site sells into. A customer typing a local number ("05...")
// means their own country, so the dial code they are browsing under is what
// fills in the gap. Without this a UAE customer entering 0501234567 -- which is
// how everyone here writes their number -- would simply be told it is invalid.
export const DIAL_CODES = {
  ae: "971", // United Arab Emirates
  sa: "966", // Saudi Arabia
  om: "968", // Oman
  qa: "974", // Qatar
  bh: "973", // Bahrain
  kw: "965", // Kuwait
}

export const DEFAULT_DIAL_CODE = "971"

/**
 * @param {string} raw            what the customer typed
 * @param {string} defaultDialCode country code to assume for a local number
 * @returns {{ ok: boolean, phone?: string, error?: string }}
 */
export const normalizePhone = (raw, defaultDialCode = DEFAULT_DIAL_CODE) => {
  let digits = String(raw || "").trim()
  if (!digits) return { ok: false, error: "Phone number is required" }

  // "+971 50 123 4567", "(050) 123-4567" and "00971501234567" are all the same
  // number written three ways. Strip the decoration before looking at it.
  digits = digits.replace(/[\s()\-.]/g, "")
  if (digits.startsWith("+")) digits = digits.slice(1)
  else if (digits.startsWith("00")) digits = digits.slice(2)

  if (!/^\d+$/.test(digits)) {
    return { ok: false, error: "Phone number can only contain digits" }
  }

  // A leading zero is the local trunk prefix. It is never part of the
  // international number, so it is dropped and the dial code put in its place.
  if (digits.startsWith("0")) {
    const code = String(defaultDialCode || DEFAULT_DIAL_CODE).replace(/\D/g, "") || DEFAULT_DIAL_CODE
    digits = code + digits.replace(/^0+/, "")
  }

  // E.164 allows 15 digits at most; nothing real is shorter than 8.
  if (digits.length < 8 || digits.length > 15) {
    return { ok: false, error: "That doesn't look like a valid phone number" }
  }

  return { ok: true, phone: digits }
}

/** "971501234567" -> "+97150 *** 4567", for showing a number back to its owner. */
export const maskPhone = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "")
  if (digits.length < 8) return ""
  // Enough of the number to recognise it as yours, not enough for a stranger
  // reading over your shoulder to dial it.
  return `+${digits.slice(0, -7)} *** ${digits.slice(-4)}`
}
