import express from "express"
import asyncHandler from "express-async-handler"
import { getClientIp } from "../middleware/permissionMiddleware.js"
import bcrypt from "bcryptjs"
import User from "../models/userModel.js"
import PendingRegistration from "../models/pendingRegistrationModel.js"
import generateToken from "../utils/generateToken.js"
import { protect } from "../middleware/authMiddleware.js"
import { sendVerificationEmail, sendAccountDeletionEmail, sendGuestAccountCreatedEmail } from "../utils/emailService.js"
import { sendResetPasswordEmail } from "../utils/emailService.js"
import crypto from "crypto"
import { attachReferralOnSignup } from "../utils/referral.js"
import { normalizePhone, maskPhone, DIAL_CODES, DEFAULT_DIAL_CODE } from "../utils/phone.js"
import { sendPhoneVerificationCode, whatsappIsConfigured, WhatsAppError } from "../utils/whatsappService.js"

const router = express.Router()

const normalizeRegistrationSource = (value) => {
  const normalized = String(value || "").trim().toLowerCase()
  return normalized === "app" ? "app" : "web"
}

const normalizeRegistrationPlatform = (value) => {
  const normalized = String(value || "").trim().toLowerCase()
  if (normalized === "android" || normalized === "ios") return normalized
  return "unknown"
}

// Addresses are compared and stored in lower case everywhere. Without this a
// capital letter in the local part makes "Khurram@gmail.com" a different account
// from "khurram@gmail.com", which is how duplicate rows got into the users
// collection in the first place.
const normalizeEmail = (value) => String(value || "").trim().toLowerCase()

// How often a WhatsApp code may be asked for. The gateway itself only releases
// one message a minute, so a shorter gap would just build a queue the customer
// cannot see; five a day is enough for a genuine mistyped number and far too
// few to be worth using as a way to pester somebody.
const PHONE_CODE_COOLDOWN_MS = 60 * 1000
const PHONE_CODE_MAX_SENDS_PER_DAY = 5
const PHONE_CODE_WINDOW_MS = 24 * 60 * 60 * 1000
const PHONE_CODE_MAX_ATTEMPTS = 5

// The dial code to assume when somebody types a local number ("0501234567").
// Taken from the country they are browsing under; a number that already carries
// its own country code is unaffected either way.
const dialCodeFor = (country) => DIAL_CODES[String(country || "").trim().toLowerCase()] || DEFAULT_DIAL_CODE

// A six-digit code and the ten minutes it is good for, matching
// userModel's generateEmailVerificationCode so both paths behave the same.
const newVerificationCode = () => ({
  code: Math.floor(100000 + Math.random() * 900000).toString(),
  expires: new Date(Date.now() + 10 * 60 * 1000),
})

// @desc    Register a new user
// @route   POST /api/users/register
// @access  Public
router.post(
  "/register",
  asyncHandler(async (req, res) => {
    const { name, email, password, phone, country, registrationSource, registrationPlatform, referralCode } =
      req.body

    const normalizedEmail = normalizeEmail(email)
    if (!normalizedEmail || !password || !String(name || "").trim()) {
      res.status(400)
      throw new Error("Name, email and password are all required")
    }

    // Only a *verified* account owns its address. An older unverified row is a
    // signup somebody abandoned, and it must not stand in the way of them trying
    // again -- that is the whole reason this used to say "User already exists" to
    // people who had never successfully registered at all.
    const existing = await User.findOne({ email: normalizedEmail })
    if (existing && existing.isEmailVerified) {
      res.status(400)
      throw new Error("User already exists")
    }
    if (existing && !existing.isEmailVerified) {
      // Clear the dead row out of the way so the attempt below owns the address.
      // Safe because an unverified account has never been able to sign in, so it
      // cannot have orders, points or anything else hanging off it.
      await User.deleteOne({ _id: existing._id, isEmailVerified: { $ne: true } })
    }

    const resolvedSource = normalizeRegistrationSource(
      registrationSource || req.headers["x-client-source"] || req.headers["x-order-source"],
    )
    const resolvedPlatform = normalizeRegistrationPlatform(
      registrationPlatform || req.headers["x-client-platform"] || req.headers["x-device-platform"],
    )

    // The number is validated when it is given, but not demanded here.
    //
    // The website's own sign-up form requires it, so every normal registration
    // carries one. Making it mandatory server-side as well would buy nothing
    // and would break any client that does not send it yet -- the mobile app
    // has no phone field, and a request that omits `registrationSource` is
    // read as "web", so such a client would fail on the very first call. An
    // account that somehow arrives without a number simply skips the WhatsApp
    // step and can prove a number later.
    //
    // To make it compulsory once every client sends one, add here:
    //   if (!phone) { res.status(400); throw new Error("WhatsApp number is required") }
    let normalizedPhone = ""
    if (phone) {
      const parsed = normalizePhone(phone, dialCodeFor(country || req.headers["x-country"]))
      if (!parsed.ok) {
        res.status(400)
        throw new Error(parsed.error)
      }
      normalizedPhone = parsed.phone
    }

    const { code, expires } = newVerificationCode()

    // Nothing is written to the users collection here. The account is held as a
    // pending registration and only becomes a User once the code comes back, so a
    // signup that is never completed leaves the address free for another try.
    const pending = await PendingRegistration.findOneAndUpdate(
      { email: normalizedEmail },
      {
        $set: {
          email: normalizedEmail,
          name: String(name).trim(),
          passwordHash: await bcrypt.hash(password, await bcrypt.genSalt(10)),
          phone: normalizedPhone,
          verificationCode: code,
          verificationExpires: expires,
          registrationSource: resolvedSource,
          registrationPlatform: resolvedSource === "app" ? resolvedPlatform : null,
          referralCode: String(referralCode || req.headers["x-referral-code"] || "").trim(),
          registrationIp: getClientIp(req),
        },
        $inc: { sendCount: 1 },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    )

    try {
      await sendVerificationEmail(pending.email, pending.name, code)
      res.status(201).json({
        message: "Registration started. Please check your email for the verification code.",
        email: pending.email,
        registrationSource: pending.registrationSource,
        registrationPlatform: pending.registrationPlatform,
        // The invite is not redeemed until the account exists, so all we can
        // honestly report here is that we are holding one.
        referralPending: Boolean(pending.referralCode),
        requiresVerification: true,
      })
    } catch (emailError) {
      console.error("Failed to send verification email:", emailError)
      res.status(201).json({
        message:
          "Registration started, but we couldn't send the verification email. Please use Resend code.",
        email: pending.email,
        registrationSource: pending.registrationSource,
        registrationPlatform: pending.registrationPlatform,
        referralPending: Boolean(pending.referralCode),
        requiresVerification: true,
      })
    }
  }),
)

// @desc    Verify email with code
// @route   POST /api/users/verify-email
// @access  Public
router.post(
  "/verify-email",
  asyncHandler(async (req, res) => {
    const { email, code } = req.body
    const normalizedEmail = normalizeEmail(email)

    // The usual path: a signup waiting to become an account. The User is created
    // here and nowhere earlier, so an address is only ever occupied by somebody
    // who proved they can read mail at it.
    const pending = await PendingRegistration.findOne({ email: normalizedEmail })
    if (pending) {
      if (!pending.codeIsValid(code)) {
        res.status(400)
        throw new Error("Invalid or expired verification code")
      }

      // Guard against the window between starting this signup and finishing it:
      // the same address could have been registered and verified by another
      // attempt in the meantime.
      const alreadyReal = await User.findOne({ email: normalizedEmail })
      if (alreadyReal) {
        await PendingRegistration.deleteOne({ _id: pending._id })
        res.status(400)
        throw new Error("This email is already registered. Please sign in instead.")
      }

      // Created with a throwaway password, then handed the real hash by a direct
      // update. `save()` would run the model's pre-save hook and bcrypt the hash
      // a second time, which would lock the customer out of the account they just
      // made; `updateOne` does not run it.
      const user = await User.create({
        name: pending.name,
        email: pending.email,
        password: crypto.randomBytes(24).toString("hex"),
        isEmailVerified: true,
        // Carried over so the customer does not type it again. Unproved until
        // they answer the WhatsApp code, which is the next step of signup.
        phone: pending.phone || "",
        isPhoneVerified: false,
        registrationSource: pending.registrationSource,
        registrationPlatform: pending.registrationPlatform,
        appRegisteredAt: pending.registrationSource === "app" ? new Date() : null,
        registrationIp: pending.registrationIp || getClientIp(req),
      })
      await User.updateOne({ _id: user._id }, { $set: { password: pending.passwordHash } })

      // Redeem the invite now that there is an account to attach it to. Never
      // throws -- a referral problem must not cost somebody their registration.
      const referralResult = await attachReferralOnSignup({
        refereeUser: user,
        code: pending.referralCode,
        source: pending.registrationSource,
      })

      await PendingRegistration.deleteOne({ _id: pending._id })

      return res.status(201).json({
        _id: user._id,
        name: user.name,
        email: user.email,
        isAdmin: user.isAdmin,
        isEmailVerified: true,
        // The client reads these to decide whether to send the customer on to
        // the WhatsApp step or straight to where they were going.
        phone: user.phone || "",
        isPhoneVerified: false,
        requiresPhoneVerification: Boolean(user.phone),
        mustChangePassword: false,
        registrationSource: user.registrationSource,
        registrationPlatform: user.registrationPlatform,
        referralApplied: referralResult.attached,
        token: generateToken(user._id),
      })
    }

    // Fallback for accounts that already existed before signups were held as
    // pending: invited customers, guests converted to users, and anyone still
    // sitting unverified in the users collection.
    const user = await User.findOne({ email: normalizedEmail })

    if (!user) {
      res.status(404)
      throw new Error("User not found")
    }

    if (user.isEmailVerified) {
      res.status(400)
      throw new Error("Email is already verified")
    }

    if (user.verifyEmailCode(code)) {
      user.isEmailVerified = true
      user.emailVerificationCode = undefined
      user.emailVerificationExpires = undefined
      await user.save()

      res.json({
        _id: user._id,
        name: user.name,
        email: user.email,
        isAdmin: user.isAdmin,
        isEmailVerified: user.isEmailVerified,
        // Drives the "choose your own password" prompt for an account an admin
        // opened on the customer's behalf.
        mustChangePassword: Boolean(user.mustChangePassword),
        registrationSource: user.registrationSource,
        registrationPlatform: user.registrationPlatform,
        token: generateToken(user._id),
      })
    } else {
      res.status(400)
      throw new Error("Invalid or expired verification code")
    }
  }),
)

// @desc    Resend verification email
// @route   POST /api/users/resend-verification
// @access  Public
router.post(
  "/resend-verification",
  asyncHandler(async (req, res) => {
    const { email } = req.body
    const normalizedEmail = normalizeEmail(email)

    // A signup still waiting to be proved -- the usual case.
    const pending = await PendingRegistration.findOne({ email: normalizedEmail })
    if (pending) {
      // One address cannot be used to post mail at somebody else indefinitely.
      if (pending.sendCount >= 8) {
        res.status(429)
        throw new Error("Too many codes requested for this email. Please try again later.")
      }

      const { code, expires } = newVerificationCode()
      pending.verificationCode = code
      pending.verificationExpires = expires
      pending.sendCount += 1
      await pending.save()

      try {
        await sendVerificationEmail(pending.email, pending.name, code)
        return res.json({ message: "Verification code sent successfully!" })
      } catch (emailError) {
        console.error("Failed to send verification email:", emailError)
        res.status(500)
        throw new Error("Failed to send verification email")
      }
    }

    const user = await User.findOne({ email: normalizedEmail })

    if (!user) {
      res.status(404)
      throw new Error("User not found")
    }

    if (user.isEmailVerified) {
      res.status(400)
      throw new Error("Email is already verified")
    }

    // Generate new verification code
    const verificationCode = user.generateEmailVerificationCode()
    await user.save()

    // Send verification email
    try {
      await sendVerificationEmail(email, user.name, verificationCode)
      res.json({
        message: "Verification code sent successfully!",
      })
    } catch (emailError) {
      console.error("Failed to send verification email:", emailError)
      res.status(500)
      throw new Error("Failed to send verification email")
    }
  }),
)

// @desc    Send a WhatsApp verification code to the signed-in user's number
// @route   POST /api/users/send-phone-code
// @access  Private
//
// Deliberately behind `protect`. The code proves a number belongs to the person
// holding the account, so there has to be an account; and an open endpoint that
// sends WhatsApp messages to any number given to it is a gift to anyone who
// wants to use our gateway to pester strangers.
//
// Note on writes: every change here goes through `updateOne`, never
// `user.save()`. The model's pre-save hook re-hashes `password`, so saving a
// loaded user document is not safe on this codebase -- see the same warning in
// the verify-email route above.
router.post(
  "/send-phone-code",
  protect,
  asyncHandler(async (req, res) => {
    if (!whatsappIsConfigured()) {
      res.status(503)
      throw new Error("WhatsApp verification is not configured. Please contact support.")
    }

    const user = await User.findById(req.user._id)
    if (!user) {
      res.status(404)
      throw new Error("User not found")
    }

    const now = Date.now()
    const changes = {}
    let phone = user.phone || ""

    // A number may be supplied either because the account has none yet, or
    // because the customer mistyped it and is correcting it on the code screen.
    if (req.body.phone) {
      const parsed = normalizePhone(req.body.phone, dialCodeFor(req.body.country || req.headers["x-country"]))
      if (!parsed.ok) {
        res.status(400)
        throw new Error(parsed.error)
      }
      if (parsed.phone !== phone) {
        // A different number is a different claim. Anything proved about the
        // old one no longer applies, and the daily allowance starts again --
        // otherwise a genuine typo could leave someone unable to verify at all.
        phone = parsed.phone
        Object.assign(changes, {
          phone,
          isPhoneVerified: false,
          phoneVerifiedAt: null,
          phoneVerificationSendCount: 0,
          phoneVerificationWindowStart: null,
          phoneVerificationLastSentAt: null,
        })
        user.phoneVerificationSendCount = 0
        user.phoneVerificationWindowStart = null
        user.phoneVerificationLastSentAt = null
        user.isPhoneVerified = false
      }
    }

    if (!phone) {
      res.status(400)
      throw new Error("Add a WhatsApp number first")
    }
    if (user.isPhoneVerified) {
      res.status(400)
      throw new Error("This number is already verified")
    }

    // The 24-hour allowance, rolled forward rather than reset on a schedule, so
    // it cannot be dodged by waiting for midnight.
    const windowStart = user.phoneVerificationWindowStart ? user.phoneVerificationWindowStart.getTime() : 0
    let sendCount = user.phoneVerificationSendCount || 0
    if (!windowStart || now - windowStart > PHONE_CODE_WINDOW_MS) {
      sendCount = 0
      changes.phoneVerificationWindowStart = new Date(now)
    }
    if (sendCount >= PHONE_CODE_MAX_SENDS_PER_DAY) {
      res.status(429)
      throw new Error("Too many codes requested for this number today. Please try again tomorrow.")
    }

    const lastSentAt = user.phoneVerificationLastSentAt ? user.phoneVerificationLastSentAt.getTime() : 0
    const sinceLast = now - lastSentAt
    if (lastSentAt && sinceLast < PHONE_CODE_COOLDOWN_MS) {
      const retryAfter = Math.ceil((PHONE_CODE_COOLDOWN_MS - sinceLast) / 1000)
      res.status(429)
      res.set("Retry-After", String(retryAfter))
      throw new Error(`Please wait ${retryAfter} seconds before asking for another code`)
    }

    const code = user.generatePhoneVerificationCode()

    // Written before the message leaves, so a code that does arrive is always
    // one we will accept. The cooldown is rolled back below if the send fails,
    // so a gateway outage does not also cost the customer a minute's wait.
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          ...changes,
          phoneVerificationCode: code,
          phoneVerificationExpires: user.phoneVerificationExpires,
          phoneVerificationAttempts: 0,
          phoneVerificationSendCount: sendCount + 1,
          phoneVerificationLastSentAt: new Date(now),
        },
      },
    )

    try {
      const result = await sendPhoneVerificationCode({ to: phone, code, name: user.name })
      return res.json({
        message: result.queued
          ? "Code is on its way to your WhatsApp. It may take up to a minute."
          : "Verification code sent to your WhatsApp",
        phone: maskPhone(phone),
        // 202 from the gateway means the message is behind its per-minute
        // sending limit. Saying "sent" there would have the customer staring at
        // a phone that has not buzzed yet and typing nothing.
        queued: result.queued,
        estimatedSendAt: result.estimatedSendAt,
        sendsLeft: PHONE_CODE_MAX_SENDS_PER_DAY - (sendCount + 1),
        cooldownSeconds: PHONE_CODE_COOLDOWN_MS / 1000,
      })
    } catch (err) {
      // Give the attempt back. The customer did nothing wrong and should not be
      // made to wait out a cooldown for a message that never left the building.
      await User.updateOne(
        { _id: user._id },
        {
          $set: {
            phoneVerificationSendCount: sendCount,
            phoneVerificationLastSentAt: user.phoneVerificationLastSentAt || null,
          },
        },
      )

      console.error("[phone-verify] send failed:", err.code || err.name, err.message)
      if (err instanceof WhatsAppError) {
        // Pass the gateway's own verdict through. A bad number is a 400 the
        // customer can fix; a dead gateway is a 502 they can only wait out.
        res.status(err.status >= 400 && err.status < 600 ? err.status : 502)
        throw new Error(err.customerMessage)
      }
      res.status(502)
      throw new Error("We couldn't send the WhatsApp code. Please try again.")
    }
  }),
)

// @desc    Verify the WhatsApp code and mark the number proved
// @route   POST /api/users/verify-phone
// @access  Private
router.post(
  "/verify-phone",
  protect,
  asyncHandler(async (req, res) => {
    const { code } = req.body
    if (!String(code || "").trim()) {
      res.status(400)
      throw new Error("Enter the 6-digit code")
    }

    const user = await User.findById(req.user._id)
    if (!user) {
      res.status(404)
      throw new Error("User not found")
    }
    if (user.isPhoneVerified) {
      return res.json({
        message: "Number already verified",
        isPhoneVerified: true,
        phone: maskPhone(user.phone),
      })
    }

    const result = user.verifyPhoneCode(code, { maxAttempts: PHONE_CODE_MAX_ATTEMPTS })

    if (!result.ok) {
      // A wrong guess is recorded whether or not the customer tries again, so
      // the limit cannot be sidestepped by abandoning the request.
      if (result.reason === "mismatch") {
        await User.updateOne(
          { _id: user._id },
          { $set: { phoneVerificationAttempts: user.phoneVerificationAttempts } },
        )
      }

      res.status(400)
      if (result.reason === "expired") throw new Error("That code has expired. Ask for a new one.")
      if (result.reason === "no_code") throw new Error("No code outstanding. Ask for a new one.")
      if (result.reason === "too_many_attempts") {
        throw new Error("Too many wrong codes. Ask for a new one.")
      }
      throw new Error(
        result.attemptsLeft > 0
          ? `Incorrect code. ${result.attemptsLeft} ${result.attemptsLeft === 1 ? "try" : "tries"} left.`
          : "Incorrect code. Ask for a new one.",
      )
    }

    // `$unset` rather than setting empty strings: a spent code should leave no
    // trace, and an absent field is what `verifyPhoneCode` reads as "no code".
    await User.updateOne(
      { _id: user._id },
      {
        $set: { isPhoneVerified: true, phoneVerifiedAt: new Date(), phoneVerificationAttempts: 0 },
        $unset: { phoneVerificationCode: "", phoneVerificationExpires: "" },
      },
    )

    return res.json({
      message: "WhatsApp number verified",
      isPhoneVerified: true,
      phone: maskPhone(user.phone),
    })
  }),
)

// @desc    Register guest as user with auto-generated password
// @route   POST /api/users/register-guest
// @access  Public
router.post(
  "/register-guest",
  asyncHandler(async (req, res) => {
    const { name, email, phone, address } = req.body

    // Check if user already exists
    const userExists = await User.findOne({ email })

    if (userExists) {
      // User already exists, just return success (they can use forgot password if needed)
      console.log(`[register-guest] User already exists with email: ${email}`)
      res.json({
        message: "Account already exists",
        alreadyExists: true,
        email: email,
      })
      return
    }

    // Generate a random password (12 characters with letters, numbers, and special chars)
    const randomPassword = crypto.randomBytes(8).toString('base64').slice(0, 12)

    // Create the user with verified email (since they already verified via guest flow)
    const user = await User.create({
      name,
      email,
      password: randomPassword,
      isEmailVerified: true,
      phone: phone || "",
      registrationIp: getClientIp(req),
      address: address ? {
        street: address.address || "",
        city: address.city || "",
        state: address.state || "",
        zipCode: address.zipCode || "",
        country: address.country || "UAE",
      } : undefined,
    })

    if (user) {
      // Send email with credentials
      try {
        await sendGuestAccountCreatedEmail(email, name, randomPassword)
        console.log(`[register-guest] Account created and email sent to: ${email}`)
        res.status(201).json({
          message: "Account created successfully! Check your email for login credentials.",
          email: user.email,
          success: true,
        })
      } catch (emailError) {
        console.error("[register-guest] Failed to send credentials email:", emailError)
        // Still return success - account was created
        res.status(201).json({
          message: "Account created successfully! However, we couldn't send the credentials email.",
          email: user.email,
          success: true,
          emailFailed: true,
        })
      }
    } else {
      res.status(400)
      throw new Error("Failed to create user account")
    }
  }),
)

// @desc    Auth user & get token
// @route   POST /api/users/login
// @access  Public
router.post(
  "/login",
  asyncHandler(async (req, res) => {
    const { email, password } = req.body
    const normalizedEmail = normalizeEmail(email)

    const user = await User.findOne({ email: normalizedEmail })

    if (user && (await user.matchPassword(password))) {
      if (!user.isEmailVerified) {
        // Answered directly rather than thrown, so the response can carry the
        // flag the sign-in form needs to offer a "Verify here" link. A thrown
        // error reaches the client as a bare message and nothing else.
        return res.status(401).json({
          message: "Please verify your email before logging in",
          requiresVerification: true,
          email: user.email,
        })
      }

      res.json({
        _id: user._id,
        name: user.name,
        email: user.email,
        isAdmin: user.isAdmin,
        isEmailVerified: user.isEmailVerified,
        // Drives the "choose your own password" prompt for an account an admin
        // opened on the customer's behalf.
        mustChangePassword: Boolean(user.mustChangePassword),
        // Carried so the account area can prompt an older customer to prove
        // their number without waiting for a separate profile fetch.
        phone: user.phone || "",
        isPhoneVerified: Boolean(user.isPhoneVerified),
        registrationSource: user.registrationSource,
        registrationPlatform: user.registrationPlatform,
        token: generateToken(user._id),
      })
    } else {
      // No account, but a signup for this address is still waiting on its code.
      // Saying "Invalid email or password" would be true and useless: the password
      // is probably right, there is simply nothing to sign in to yet. Only told to
      // someone who also got the password right, so this cannot be used to find
      // out which addresses have signups pending.
      if (!user) {
        const pending = await PendingRegistration.findOne({ email: normalizedEmail })
        if (pending && (await bcrypt.compare(String(password || ""), pending.passwordHash))) {
          return res.status(401).json({
            message: "Please verify your email to finish creating your account",
            requiresVerification: true,
            email: pending.email,
          })
        }
      }

      res.status(401)
      throw new Error("Invalid email or password")
    }
  }),
)

// @desc    Forgot password - send reset link
// @route   POST /api/users/forgot-password
// @access  Public
router.post(
  "/forgot-password",
  asyncHandler(async (req, res) => {
    const { email } = req.body;
    const user = await User.findOne({ email });
    if (!user) {
      // Always respond with success to prevent email enumeration
      return res.json({ message: "If this email is registered, a reset link has been sent." });
    }
    const resetToken = user.generatePasswordResetToken();
    // Set expiry to 60 minutes
    user.resetPasswordExpires = new Date(Date.now() + 60 * 60 * 1000);
    await user.save();
    const clientBaseUrl = (process.env.CLIENT_URL || "http://localhost:5173").replace(/\/+$/, "");
    const resetPath = process.env.RESET_PASSWORD_PATH || "/ae-en/reset-password";
    const normalizedResetPath = resetPath.startsWith("/") ? resetPath : `/${resetPath}`;
    const resetLink = `${clientBaseUrl}${normalizedResetPath}?token=${encodeURIComponent(resetToken)}`;
    await sendResetPasswordEmail(user.email, user.name, resetLink);
    res.json({ message: "If this email is registered, a reset link has been sent." });
  })
);

// @desc    Reset password
// @route   POST /api/users/reset-password
// @access  Public
router.post(
  "/reset-password",
  asyncHandler(async (req, res) => {
    const { token, password } = req.body;
    const user = await User.findOne({
      resetPasswordToken: token,
      resetPasswordExpires: { $gt: new Date() },
    });
    if (!user) {
      res.status(400);
      throw new Error("Invalid or expired reset token");
    }
    user.password = password;
    // Their own password now, so the change prompt is done with.
    user.mustChangePassword = false;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    await user.save();
    res.json({ message: "Password has been reset successfully." });
  })
);

// @desc    Get user profile
// @route   GET /api/users/profile
// @access  Private
router.get(
  "/profile",
  protect,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id)
      .populate("referralType", "name color description refereeDiscountValue referrerDiscountValue isDefault")
      .populate("loyaltyType", "name color description earnMultiplier customEarnPointsPerAed isDefault")

    if (user) {
      // Auto-migrate legacy address to addresses array if addresses array is empty
      if (
        (!user.addresses || user.addresses.length === 0) &&
        user.address &&
        (user.address.street || user.address.city)
      ) {
        const street = (user.address.street || "").trim()
        const city = (user.address.city || "").trim()
        const phone = (user.phone || "").trim()

        if (street && city) {
          const migratedAddress = {
            name: "Default Address",
            phone: phone || "0500000000",
            address: street,
            city: city,
            state: user.address.state || "",
            zipCode: user.address.zipCode || "",
            isDefault: true,
          }
          user.addresses.push(migratedAddress)
          await user.save()
        }
      }

      res.json({
        _id: user._id,
        name: user.name,
        email: user.email,
        isAdmin: user.isAdmin,
        isEmailVerified: user.isEmailVerified,
        mustChangePassword: Boolean(user.mustChangePassword),
        phone: user.phone,
        isPhoneVerified: Boolean(user.isPhoneVerified),
        phoneVerifiedAt: user.phoneVerifiedAt || null,
        address: user.address,
        addresses: user.addresses || [],
        dateOfBirth: user.dateOfBirth,
        gender: user.gender,
        preferences: user.preferences,
        wishlist: user.wishlist,
        referralType: user.referralType || null,
        loyaltyType: user.loyaltyType || null,
      })
    } else {
      res.status(404)
      throw new Error("User not found")
    }
  }),
)

// @desc    Replace a temporary password with one the customer chose
// @route   PUT /api/users/set-password
// @access  Private
//
// Separate from the profile update, which asks for the current password. Here
// the customer has just signed in with the temporary one, so demanding it
// again only puts a wall in front of the thing we are asking them to do. It is
// accepted once, on an account still flagged for it, and never again.
router.put(
  "/set-password",
  protect,
  asyncHandler(async (req, res) => {
    const { password } = req.body || {}

    if (!password || String(password).length < 6) {
      res.status(400)
      throw new Error("Password must be at least 6 characters")
    }

    const user = await User.findById(req.user._id)

    if (!user) {
      res.status(404)
      throw new Error("User not found")
    }

    if (!user.mustChangePassword) {
      res.status(400)
      throw new Error("Use Change Password in your profile to update your password")
    }

    user.password = password
    user.mustChangePassword = false
    await user.save()

    res.json({ message: "Password updated", mustChangePassword: false })
  }),
)

// @desc    Update user profile
// @route   PUT /api/users/profile
// @access  Private
router.put(
  "/profile",
  protect,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id)

    if (user) {
      user.name = req.body.name || user.name
      user.email = req.body.email || user.email

      // Changing the number drops the proof that came with the old one.
      // Without this, somebody could verify a number they control, then edit
      // their profile to any other number and keep the verified badge on it.
      if (req.body.phone) {
        const parsed = normalizePhone(req.body.phone, dialCodeFor(req.body.country || req.headers["x-country"]))
        if (!parsed.ok) {
          res.status(400)
          throw new Error(parsed.error)
        }
        if (parsed.phone !== user.phone) {
          user.phone = parsed.phone
          user.isPhoneVerified = false
          user.phoneVerifiedAt = null
          user.phoneVerificationCode = undefined
          user.phoneVerificationExpires = undefined
          user.phoneVerificationAttempts = 0
          // A different number gets its own daily allowance; otherwise a
          // corrected typo could leave somebody unable to verify at all.
          user.phoneVerificationSendCount = 0
          user.phoneVerificationWindowStart = null
          user.phoneVerificationLastSentAt = null
        }
      }

      user.address = req.body.address || user.address
      user.dateOfBirth = req.body.dateOfBirth || user.dateOfBirth
      user.gender = req.body.gender || user.gender
      user.preferences = req.body.preferences || user.preferences

      if (req.body.password) {
        if (!req.body.currentPassword) {
          res.status(400)
          throw new Error("Please provide your current password to change it")
        }
        const isMatch = await user.matchPassword(req.body.currentPassword)
        if (!isMatch) {
          res.status(400)
          throw new Error("Incorrect current password")
        }
        user.password = req.body.password
        user.mustChangePassword = false
      }

      const updatedUser = await user.save()

      res.json({
        _id: updatedUser._id,
        name: updatedUser.name,
        email: updatedUser.email,
        isAdmin: updatedUser.isAdmin,
        isEmailVerified: updatedUser.isEmailVerified,
        phone: updatedUser.phone,
        isPhoneVerified: Boolean(updatedUser.isPhoneVerified),
        phoneVerifiedAt: updatedUser.phoneVerifiedAt || null,
        address: updatedUser.address,
        addresses: updatedUser.addresses || [],
        dateOfBirth: updatedUser.dateOfBirth,
        gender: updatedUser.gender,
        preferences: updatedUser.preferences,
        token: generateToken(updatedUser._id),
      })
    } else {
      res.status(404)
      throw new Error("User not found")
    }
  }),
)

// @desc    Get user saved addresses
// @route   GET /api/users/addresses
// @access  Private
router.get(
  "/addresses",
  protect,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id)
    if (user) {
      // Auto-migrate legacy address to addresses array if addresses array is empty
      if (
        (!user.addresses || user.addresses.length === 0) &&
        user.address &&
        (user.address.street || user.address.city)
      ) {
        const street = (user.address.street || "").trim()
        const city = (user.address.city || "").trim()
        const phone = (user.phone || "").trim()

        if (street && city) {
          const migratedAddress = {
            name: "Default Address",
            phone: phone || "0500000000",
            address: street,
            city: city,
            state: user.address.state || "",
            zipCode: user.address.zipCode || "",
            isDefault: true,
          }
          user.addresses.push(migratedAddress)
          await user.save()
        }
      }
      res.json(user.addresses || [])
    } else {
      res.status(404)
      throw new Error("User not found")
    }
  }),
)

// @desc    Add a new address
// @route   POST /api/users/addresses
// @access  Private
router.post(
  "/addresses",
  protect,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id)
    if (user) {
      const { name, phone, email, address, city, state, zipCode, country, isDefault } = req.body

      if (!name || !phone || !address || !city) {
        res.status(400)
        throw new Error("Please provide name, phone, address, and city")
      }

      if (isDefault) {
        user.addresses.forEach((addr) => {
          addr.isDefault = false
        })
      }

      const newAddress = {
        name,
        phone,
        email,
        address,
        city,
        state,
        zipCode,
        country: country || "UAE",
        isDefault: isDefault || user.addresses.length === 0,
      }

      user.addresses.push(newAddress)
      await user.save()
      res.status(201).json(user.addresses)
    } else {
      res.status(404)
      throw new Error("User not found")
    }
  }),
)

// @desc    Update a saved address
// @route   PUT /api/users/addresses/:addressId
// @access  Private
router.put(
  "/addresses/:addressId",
  protect,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id)
    if (user) {
      const address = user.addresses.id(req.params.addressId)
      if (address) {
        const { name, phone, email, address: addressText, city, state, zipCode, country, isDefault } = req.body

        address.name = name !== undefined ? name : address.name
        address.phone = phone !== undefined ? phone : address.phone
        address.email = email !== undefined ? email : address.email
        address.address = addressText !== undefined ? addressText : address.address
        address.city = city !== undefined ? city : address.city
        address.state = state !== undefined ? state : address.state
        address.zipCode = zipCode !== undefined ? zipCode : address.zipCode
        if (country !== undefined) address.country = country

        if (isDefault) {
          user.addresses.forEach((addr) => {
            if (addr._id.toString() !== req.params.addressId) {
              addr.isDefault = false
            }
          })
          address.isDefault = true
        }

        await user.save()
        res.json(user.addresses)
      } else {
        res.status(404)
        throw new Error("Address not found")
      }
    } else {
      res.status(404)
      throw new Error("User not found")
    }
  }),
)

// @desc    Delete a saved address
// @route   DELETE /api/users/addresses/:addressId
// @access  Private
router.delete(
  "/addresses/:addressId",
  protect,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id)
    if (user) {
      user.addresses = user.addresses.filter((addr) => addr._id.toString() !== req.params.addressId)

      if (user.addresses.length > 0 && !user.addresses.some((addr) => addr.isDefault)) {
        user.addresses[0].isDefault = true
      }

      await user.save()
      res.json(user.addresses)
    } else {
      res.status(404)
      throw new Error("User not found")
    }
  }),
)

// @desc    Set address as default
// @route   PUT /api/users/addresses/:addressId/default
// @access  Private
router.put(
  "/addresses/:addressId/default",
  protect,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.user._id)
    if (user) {
      let addressFound = false
      user.addresses.forEach((addr) => {
        if (addr._id.toString() === req.params.addressId) {
          addr.isDefault = true
          addressFound = true
        } else {
          addr.isDefault = false
        }
      })

      if (addressFound) {
        await user.save()
        res.json(user.addresses)
      } else {
        res.status(404)
        throw new Error("Address not found")
      }
    } else {
      res.status(404)
      throw new Error("User not found")
    }
  }),
)

// @desc    Get all users (Admin only)
// @route   GET /api/users
// @access  Private/Admin
router.get(
  "/",
  protect,
  asyncHandler(async (req, res) => {
    const users = await User.find({}).select("-password")
    res.json(users)
  }),
)

// @desc    Delete user (Admin only)
// @route   DELETE /api/users/:id
// @access  Private/Admin
router.delete(
  "/:id",
  protect,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.params.id)

    if (user) {
      await User.findByIdAndDelete(req.params.id)
      res.json({ message: "User removed" })
    } else {
      res.status(404)
      throw new Error("User not found")
    }
  }),
)

// @desc    Get user by ID (Admin only)
// @route   GET /api/users/:id
// @access  Private/Admin
router.get(
  "/:id",
  protect,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.params.id).select("-password")

    if (user) {
      res.json(user)
    } else {
      res.status(404)
      throw new Error("User not found")
    }
  }),
)

// @desc    Update user (Admin only)
// @route   PUT /api/users/:id
// @access  Private/Admin
router.put(
  "/:id",
  protect,
  asyncHandler(async (req, res) => {
    const user = await User.findById(req.params.id)

    if (user) {
      user.name = req.body.name || user.name
      user.email = req.body.email || user.email
      user.isAdmin = Boolean(req.body.isAdmin)

      const updatedUser = await user.save()

      res.json({
        _id: updatedUser._id,
        name: updatedUser.name,
        email: updatedUser.email,
        isAdmin: updatedUser.isAdmin,
        isEmailVerified: updatedUser.isEmailVerified,
      })
    } else {
      res.status(404)
      throw new Error("User not found")
    }
  }),
)

// @desc    Request account deletion - sends 6-digit code via email
// @route   POST /api/users/request-account-deletion
// @access  Private
router.post(
  "/request-account-deletion",
  protect,
  asyncHandler(async (req, res) => {
    console.log("[Account Deletion] Request received for user:", req.user._id)
    const user = await User.findById(req.user._id)

    if (!user) {
      res.status(404)
      throw new Error("User not found")
    }

    console.log("[Account Deletion] User found:", user.email)

    // Generate deletion verification code
    const deletionCode = user.generateDeleteAccountCode()
    console.log("[Account Deletion] Generated code:", deletionCode)
    await user.save()
    console.log("[Account Deletion] User saved with code")

    // Send deletion verification email
    try {
      console.log("[Account Deletion] Attempting to send email to:", user.email)
      await sendAccountDeletionEmail(user.email, user.name, deletionCode)
      console.log("[Account Deletion] Email sent successfully")
      res.json({
        message: "Account deletion verification code sent to your email. Please check your inbox.",
      })
    } catch (emailError) {
      console.error("[Account Deletion] Failed to send email:", emailError)
      console.error("[Account Deletion] Error stack:", emailError.stack)
      res.status(500)
      throw new Error("Failed to send verification email. Please try again later.")
    }
  }),
)

// @desc    Verify deletion code and delete account
// @route   POST /api/users/verify-account-deletion
// @access  Private
router.post(
  "/verify-account-deletion",
  protect,
  asyncHandler(async (req, res) => {
    const { code } = req.body

    if (!code) {
      res.status(400)
      throw new Error("Verification code is required")
    }

    const user = await User.findById(req.user._id)

    if (!user) {
      res.status(404)
      throw new Error("User not found")
    }

    // Verify the deletion code
    if (user.verifyDeleteAccountCode(code)) {
      // Code is valid, delete the user account
      await User.findByIdAndDelete(user._id)
      
      res.json({
        message: "Your account has been successfully deleted. We're sorry to see you go.",
      })
    } else {
      res.status(400)
      throw new Error("Invalid or expired verification code. Please request a new code.")
    }
  }),
)

export default router
