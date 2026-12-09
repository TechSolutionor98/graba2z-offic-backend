/**
 * Create (or re-scope) the SEO admin account.
 *
 * This account is for the person who writes blog posts and fills in page SEO.
 * It is an admin, but only of those two sections: the permission list below is
 * exhaustive, and middleware/authMiddleware.js turns every other admin path
 * into a 403 for it. Uploads are deliberately not restricted -- a blog post
 * needs images.
 *
 * Re-running this on an existing account resets its permissions to exactly this
 * list, which is the point: it is how you take access back as well as grant it.
 * The password is only set when creating, so re-running never disturbs one the
 * account holder has since changed.
 *
 * Usage:
 *   node scripts/createSeoAdmin.js <email> <password>
 *   node scripts/createSeoAdmin.js <email>            # existing account, re-scope only
 */

import dotenv from "dotenv"
import User from "../models/userModel.js"
import connectDB from "../config/db.js"

dotenv.config()

// Everything this account may touch. Anything absent is denied, including the
// catch-all `fullAccess`, which is spelled out rather than left off so that
// nobody reading this has to wonder.
const SEO_PERMISSIONS = {
  fullAccess: false,
  dashboard: true, // the admin home; without it there is nowhere to land after login
  blogs: true, // posts, blog categories, blog brands, topics, comments
  seoSettings: true, // per-page SEO, redirects, IndexNow, Merchant feed
}

const run = async () => {
  const email = (process.argv[2] || "").trim().toLowerCase()
  const password = process.argv[3]

  if (!email) {
    console.error("❌ Please provide an email address")
    console.log("Usage: node scripts/createSeoAdmin.js <email> [password]")
    process.exit(1)
  }

  try {
    await connectDB()

    let user = await User.findOne({ email })

    if (user) {
      console.log(`📝 ${email} already exists — re-applying SEO permissions...`)
      user.isAdmin = true
      user.isSuperAdmin = false
      user.adminPermissions = SEO_PERMISSIONS
      user.isEmailVerified = true
      if (password) {
        user.password = password
        console.log("   Password reset as requested.")
      }
      await user.save()
      console.log("✅ Permissions updated.")
    } else {
      if (!password) {
        console.error("❌ No account with that email — a password is required to create one.")
        process.exit(1)
      }
      user = await User.create({
        name: "SEO Team",
        email,
        password,
        isAdmin: true,
        isSuperAdmin: false,
        adminPermissions: SEO_PERMISSIONS,
        isEmailVerified: true, // an admin invited by hand has nobody to click a link for them
      })
      console.log(`✅ Created SEO admin: ${email}`)
    }

    console.log("\n📋 Account")
    console.log(`   id            ${user._id}`)
    console.log(`   email         ${user.email}`)
    console.log(`   isAdmin       ${user.isAdmin}`)
    console.log(`   isSuperAdmin  ${user.isSuperAdmin}`)
    console.log(`   can access    ${Object.entries(SEO_PERMISSIONS).filter(([, v]) => v).map(([k]) => k).join(", ")}`)
    console.log("   everything else is denied by the API, not just hidden in the UI.")

    process.exit(0)
  } catch (error) {
    console.error("❌ Error:", error.message)
    process.exit(1)
  }
}

run()
