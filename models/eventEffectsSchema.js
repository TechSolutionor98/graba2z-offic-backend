import mongoose from "mongoose"

const imageUrlValid = (value) => {
  if (value === "") return true
  if (typeof value !== "string" || value.length > 2048 || /[\\\s\u0000-\u001f]/.test(value)) return false
  if (/^\/(?!\/)/.test(value)) return true
  try {
    const url = new URL(value)
    return ["http:", "https:"].includes(url.protocol) && !!url.hostname && !url.username && !url.password
  } catch { return false }
}
const effectTypes = ["snow", "confetti", "sparkles", "gifts", "hearts", "petals", "bubbles", "emoji", "image"]
const directions = ["left", "right", "down", "up"]
const imageField = () => ({ type: String, default: "", maxlength: 2048, validate: { validator: imageUrlValid, message: "Use an uploaded image or an HTTP(S) image URL." } })
const colorField = (fallback = "") => ({ type: String, default: fallback, validate: { validator: (v) => v === "" || /^#[a-f\d]{6}$/i.test(v), message: "Use a six-digit hex color." } })
const layerSchema = new mongoose.Schema({
  id: { type: String, required: true, match: /^[a-zA-Z0-9_-]{1,80}$/ },
  type: { type: String, enum: effectTypes, default: "sparkles" },
  direction: { type: String, enum: directions, default: "left" },
  density: { type: Number, min: 1, max: 40, default: 14, validate: Number.isInteger },
  size: { type: Number, min: 8, max: 80, default: 20 },
  speed: { type: Number, min: 5, max: 40, default: 14 },
  color: colorField("#d8b15e"),
  emoji: { type: String, maxlength: 32, default: "✨" },
  imageUrl: imageField(),
}, { _id: false })
layerSchema.pre("validate", function (next) {
  if (this.type === "image" && !this.imageUrl) this.invalidate("imageUrl", "Upload an effect image.")
  if (this.type === "emoji" && !this.emoji?.trim()) this.invalidate("emoji", "Add an effect emoji.")
  if (!this.color) this.invalidate("color", "Choose an effect color.")
  next()
})

// Mirrors client/src/theme/eventEffects.mjs. The flat fields preserve older themes.
const configFields = {
  preset: { type: String, enum: ["winter", "christmas", "newyear", "ramadan", "eid", "sale", "custom"], default: "winter" },
  animation: { type: String, enum: ["none", ...effectTypes], default: "snow" },
  intensity: { type: String, enum: ["light", "medium"], default: "light" },
  name: { type: String, trim: true, required: true, maxlength: 80, default: "Winter event" },
  showDecoration: { type: Boolean, default: true },
  showOffer: { type: Boolean, default: true },
  showOnMobile: { type: Boolean, default: true },
  scope: { type: String, enum: ["all", "home"], default: "all" },
  title: { type: String, trim: true, maxlength: 80, default: "Winter offers" },
  titleAr: { type: String, trim: true, maxlength: 80, default: "عروض الشتاء" },
  message: { type: String, trim: true, maxlength: 180, default: "A little winter magic. Explore this season’s offers." },
  messageAr: { type: String, trim: true, maxlength: 180, default: "أجواء شتوية مميزة. اكتشف عروض هذا الموسم." },
  buttonText: { type: String, trim: true, maxlength: 40, default: "Explore offers" },
  buttonTextAr: { type: String, trim: true, maxlength: 40, default: "اكتشف العروض" },
  link: { type: String, trim: true, maxlength: 500, default: "/offers/special-offers",
    validate: { validator: (v) => /^\/(?!\/)/.test(v) && !/[\\\s\u0000-\u001f]/.test(v), message: "Use an internal website path for the event offer link." } },
  startsAt: { type: String, default: "", validate: { validator: (v) => !v || Number.isFinite(Date.parse(v)), message: "Invalid event start date." } },
  endsAt: { type: String, default: "", validate: { validator: (v) => !v || Number.isFinite(Date.parse(v)), message: "Invalid event end date." } },
  color: colorField(), accent: colorField(),
  artwork: { type: String, enum: ["preset", "gifts", "lantern", "custom"], default: "preset" },
  artworkUrl: imageField(),
  decorationSize: { type: Number, min: 80, max: 260, default: 160, validate: Number.isInteger },
  entrance: { type: String, enum: ["drop-left", "float", "none"], default: "drop-left" },
  direction: { type: String, enum: directions, default: "left" },
  speed: { type: Number, min: 5, max: 40, default: 14 },
  particleSize: { type: Number, min: 8, max: 80, default: 28 },
  particleEmoji: { type: String, maxlength: 32, default: "✨" },
  particleImageUrl: imageField(),
  layers: { type: [layerSchema], default: [] },
}
function validateConfig(next) {
  if (this.showOffer && !this.title?.trim()) this.invalidate("title", "Add an offer title.")
  if (this.showOffer && !this.buttonText?.trim()) this.invalidate("buttonText", "Add offer button text.")
  if (this.showDecoration && this.artwork === "custom" && !this.artworkUrl) this.invalidate("artworkUrl", "Upload a decoration image.")
  if (this.animation === "image" && !this.particleImageUrl) this.invalidate("particleImageUrl", "Upload an effect image.")
  if (this.animation === "emoji" && !this.particleEmoji?.trim()) this.invalidate("particleEmoji", "Add an effect emoji.")
  if (this.startsAt && this.endsAt && Date.parse(this.endsAt) <= Date.parse(this.startsAt)) this.invalidate("endsAt", "The event end must be after its start.")
  const ids = (this.layers || []).map((layer) => layer.id)
  if (new Set(ids).size !== ids.length) this.invalidate("layers", "Effect layers must have unique identifiers.")
  next()
}
const savedEventSchema = new mongoose.Schema({ ...configFields, id: { type: String, required: true, match: /^[a-zA-Z0-9_-]{1,80}$/ } }, { _id: false })
savedEventSchema.pre("validate", validateConfig)
const eventEffectsSchema = new mongoose.Schema({
  ...configFields,
  enabled: { type: Boolean, default: false },
  activeEventId: { type: String, default: "", maxlength: 80 },
  savedEvents: { type: [savedEventSchema], default: [] },
}, { _id: false })
eventEffectsSchema.pre("validate", validateConfig)
eventEffectsSchema.pre("validate", function (next) {
  const ids = this.savedEvents.map((saved) => saved.id)
  if (new Set(ids).size !== ids.length) this.invalidate("savedEvents", "Saved events must have unique identifiers.")
  if (this.activeEventId && !ids.includes(this.activeEventId)) this.invalidate("activeEventId", "Choose an existing saved event.")
  next()
})
export default eventEffectsSchema

