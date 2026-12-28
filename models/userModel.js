import mongoose from "mongoose"
import bcrypt from "bcryptjs"

const userSchema = mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
    },
    password: {
      type: String,
      required: true,
    },
    isAdmin: {
      type: Boolean,
      required: true,
      default: false,
    },
    isSuperAdmin: {
      type: Boolean,
      default: false,
    },
    adminPermissions: {
      // Full access to everything
      fullAccess: { type: Boolean, default: false },
      // Granular permissions for each admin section
      dashboard: { type: Boolean, default: false },
      products: { type: Boolean, default: false },
      inventory: { type: Boolean, default: false },
      categories: { type: Boolean, default: false },
      subcategories: { type: Boolean, default: false },
      brands: { type: Boolean, default: false },
      orders: { type: Boolean, default: false },
      users: { type: Boolean, default: false },
      reviews: { type: Boolean, default: false },
      blogs: { type: Boolean, default: false },
      banners: { type: Boolean, default: false },
      homeSections: { type: Boolean, default: false },
      offerPages: { type: Boolean, default: false },
      gamingZone: { type: Boolean, default: false },
      coupons: { type: Boolean, default: false },
      deliveryCharges: { type: Boolean, default: false },
      settings: { type: Boolean, default: false },
      emailTemplates: { type: Boolean, default: false },
      newsletter: { type: Boolean, default: false },
      requestCallbacks: { type: Boolean, default: false },
      notifyMe: { type: Boolean, default: false },
      bulkPurchase: { type: Boolean, default: false },
      buyerProtection: { type: Boolean, default: false },
      stockAdjustment: { type: Boolean, default: false },
      seoSettings: { type: Boolean, default: false },
      cache: { type: Boolean, default: false },
      volumes: { type: Boolean, default: false },
      warranty: { type: Boolean, default: false },
      colors: { type: Boolean, default: false },
      units: { type: Boolean, default: false },
      tax: { type: Boolean, default: false },
      sizes: { type: Boolean, default: false },
      adminManagement: { type: Boolean, default: false },
      activityLogs: { type: Boolean, default: false },
      appDiscounts: { type: Boolean, default: false },
      loyalty: { type: Boolean, default: false },
      referrals: { type: Boolean, default: false },
      pushNotifications: { type: Boolean, default: false },
      whatsapp: { type: Boolean, default: false },
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    isEmailVerified: {
      type: Boolean,
      default: false,
    },
    // Set when an account is opened for a customer by an admin rather than by
    // the customer themselves -- they never chose the password they have, so
    // they are asked to replace it the first time they sign in.
    mustChangePassword: {
      type: Boolean,
      default: false,
    },
    emailVerificationCode: {
      type: String,
    },
    emailVerificationExpires: {
      type: Date,
    },
    phone: {
      type: String,
    },

    // --- WhatsApp number verification ------------------------------------
    // The number is proved the same way the email address is: a six-digit code
    // the customer has to read off their own phone. Kept on the User rather
    // than on the pending signup because a number can also be changed, and
    // re-proved, long after the account exists.
    isPhoneVerified: {
      type: Boolean,
      default: false,
    },
    phoneVerifiedAt: {
      type: Date,
      default: null,
    },
    phoneVerificationCode: {
      type: String,
    },
    phoneVerificationExpires: {
      type: Date,
    },
    // Wrong guesses against the code currently outstanding. Six digits is a
    // million combinations, but the code lives for ten minutes and an attacker
    // only needs to be lucky once, so it is burned after a few misses instead
    // of being left standing for the full window.
    phoneVerificationAttempts: {
      type: Number,
      default: 0,
    },
    // Codes sent in the current 24-hour window, and when the last one went.
    // Without these one account could be used to send WhatsApp messages at
    // somebody else's phone over and over: it costs us and it harasses them.
    phoneVerificationSendCount: {
      type: Number,
      default: 0,
    },
    phoneVerificationLastSentAt: {
      type: Date,
      default: null,
    },
    phoneVerificationWindowStart: {
      type: Date,
      default: null,
    },

    address: {
      street: String,
      city: String,
      state: String,
      zipCode: String,
      country: String,
    },
    addresses: [
      {
        name: { type: String, required: true },
        phone: { type: String, required: true },
        email: { type: String },
        address: { type: String, required: true },
        city: { type: String, required: true },
        state: { type: String },
        zipCode: { type: String },
        country: { type: String, default: "UAE" },
        isDefault: { type: Boolean, default: false },
      }
    ],
    dateOfBirth: {
      type: Date,
    },
    gender: {
      type: String,
      enum: ["male", "female", "other"],
    },
    preferences: {
      newsletter: {
        type: Boolean,
        default: true,
      },
      notifications: {
        type: Boolean,
        default: true,
      },
    },
    wishlist: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Product",
      },
    ],
    resetPasswordToken: String,
    resetPasswordExpires: Date,
    deleteAccountCode: String,
    deleteAccountExpires: Date,
    // Spendable loyalty balance. This is a counter, not the record of truth -- every
    // movement is also written to LoyaltyTransaction, and the two are only ever changed
    // together (atomic $inc here + a ledger row). Pending points are NOT included: they
    // are summed from the ledger on demand.
    loyaltyPoints: {
      type: Number,
      default: 0,
      min: 0,
    },
    // Running total ever earned, for tier/reporting purposes. Never decreases.
    loyaltyLifetimePoints: {
      type: Number,
      default: 0,
      min: 0,
    },
    // Assigned Loyalty Tier / Point Type (e.g. Silver, Gold, Platinum)
    loyaltyType: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "LoyaltyType",
      default: null,
      index: true,
    },
    // Assigned Referral Tier / Type (e.g. Silver, Gold, Platinum)
    referralType: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ReferralType",
      default: null,
      index: true,
    },
    // ---- Referrals ----
    // This customer's own share code. Generated on demand the first time they open the
    // referral panel, so accounts that never use the programme never carry one. Sparse,
    // because most rows have no value until then.
    // No default: a sparse unique index skips documents where the field is absent, but
    // still indexes an explicit null -- so defaulting to null would make the second
    // customer to register collide with the first.
    referralCode: {
      type: String,
      unique: true,
      sparse: true,
      uppercase: true,
      trim: true,
    },
    // Who invited this customer, set once at registration and never changed. The
    // relationship itself, and everything either side earned from it, lives on the
    // Referral document; this is the denormalised pointer so a user row alone can answer
    // "was this signup referred?".
    referredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    referredAt: {
      type: Date,
      default: null,
    },

    registrationSource: {
      type: String,
      enum: ["web", "app"],
      default: "web",
    },
    registrationPlatform: {
      type: String,
      enum: ["android", "ios", "unknown", null],
      default: null,
    },
    appRegisteredAt: {
      type: Date,
      default: null,
    },
    // Request IP captured when the account is created. It is diagnostic data,
    // not a verified location, so the admin table shows it without geolocation.
    registrationIp: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  },
)

// Method to match password
userSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password)
}

// Method to generate email verification code - THIS IS THE MISSING METHOD
userSchema.methods.generateEmailVerificationCode = function () {
  // Generate 6-digit code
  const code = Math.floor(100000 + Math.random() * 900000).toString()

  // Set code and expiration (10 minutes)
  this.emailVerificationCode = code
  this.emailVerificationExpires = new Date(Date.now() + 10 * 60 * 1000) // 10 minutes

  return code
}

// Method to verify email code
userSchema.methods.verifyEmailCode = function (code) {
  if (!this.emailVerificationCode || !this.emailVerificationExpires) {
    return false
  }

  // Check if code has expired
  if (new Date() > this.emailVerificationExpires) {
    return false
  }

  // Check if code matches
  return this.emailVerificationCode === code
}

// Method to generate a WhatsApp verification code. Mirrors the email one above
// so both flows behave identically: six digits, good for ten minutes.
userSchema.methods.generatePhoneVerificationCode = function () {
  const code = Math.floor(100000 + Math.random() * 900000).toString()

  this.phoneVerificationCode = code
  this.phoneVerificationExpires = new Date(Date.now() + 10 * 60 * 1000)
  // A new code starts a fresh set of guesses. Carrying the old count over would
  // mean a customer who mistyped twice gets fewer tries at a code they have
  // only just received.
  this.phoneVerificationAttempts = 0

  return code
}

// Returns why it failed rather than a bare false, because the three cases need
// three different things said to the customer: ask for a new code, wait, or
// just try typing it again.
userSchema.methods.verifyPhoneCode = function (code, { maxAttempts = 5 } = {}) {
  if (!this.phoneVerificationCode || !this.phoneVerificationExpires) {
    return { ok: false, reason: "no_code" }
  }
  if (new Date() > this.phoneVerificationExpires) {
    return { ok: false, reason: "expired" }
  }
  if (this.phoneVerificationAttempts >= maxAttempts) {
    return { ok: false, reason: "too_many_attempts" }
  }
  if (this.phoneVerificationCode !== String(code).trim()) {
    this.phoneVerificationAttempts += 1
    const attemptsLeft = Math.max(0, maxAttempts - this.phoneVerificationAttempts)
    return { ok: false, reason: "mismatch", attemptsLeft }
  }
  return { ok: true }
}

// Method to generate password reset token
userSchema.methods.generatePasswordResetToken = function () {
  // Generate random token
  const resetToken = Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15)

  // Hash token and set to resetPasswordToken field
  this.resetPasswordToken = resetToken
  this.resetPasswordExpires = new Date(Date.now() + 30 * 60 * 1000) // 30 minutes

  return resetToken
}

// Method to generate account deletion code
userSchema.methods.generateDeleteAccountCode = function () {
  // Generate 6-digit code
  const code = Math.floor(100000 + Math.random() * 900000).toString()

  // Set code and expiration (10 minutes)
  this.deleteAccountCode = code
  this.deleteAccountExpires = new Date(Date.now() + 10 * 60 * 1000) // 10 minutes

  return code
}

// Method to verify account deletion code
userSchema.methods.verifyDeleteAccountCode = function (code) {
  if (!this.deleteAccountCode || !this.deleteAccountExpires) {
    return false
  }

  // Check if code has expired
  if (new Date() > this.deleteAccountExpires) {
    return false
  }

  // Check if code matches
  return this.deleteAccountCode === code
}

// Encrypt password before saving
userSchema.pre("save", async function (next) {
  // `return`, not a bare next(). Without it the hook carried on and hashed the
  // password again on EVERY save -- so saving a user for any other reason
  // (changing their permissions, a loyalty tier, a referral count) silently
  // re-hashed the stored hash and locked them out of their own account.
  if (!this.isModified("password")) {
    return next()
  }

  const salt = await bcrypt.genSalt(10)
  this.password = await bcrypt.hash(this.password, salt)
  next()
})

const User = mongoose.model("User", userSchema)

export default User
