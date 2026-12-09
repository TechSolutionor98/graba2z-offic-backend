import jwt from "jsonwebtoken"
import User from "../models/userModel.js"
import { permissionForPath } from "../config/adminModuleScopes.js"

// Protect routes
export const protect = async (req, res, next) => {
  let token

  try {
    if (req.headers.authorization && req.headers.authorization.startsWith("Bearer")) {
      token = req.headers.authorization.split(" ")[1]
      console.log("🔐 Raw token received:", token ? `${token.substring(0, 20)}...` : "Missing")

      // Check if token is properly formatted
      if (!token || token === "null" || token === "undefined") {
        console.log("❌ Invalid token format")
        return res.status(401).json({ message: "Not authorized, invalid token format" })
      }

      // Verify JWT token
      const decoded = jwt.verify(token, process.env.JWT_SECRET)
      console.log("✅ Token decoded successfully, user ID:", decoded.id)

      // Find user with admin permissions
      req.user = await User.findById(decoded.id).select("-password")

      if (!req.user) {
        console.log("❌ User not found with ID:", decoded.id)
        return res.status(401).json({ message: "Not authorized, user not found" })
      }

      console.log("✅ User authenticated:", req.user.email, "isAdmin:", req.user.isAdmin, "isSuperAdmin:", req.user.isSuperAdmin)
      next()
    } else {
      console.log("❌ No authorization header found")
      console.log("Available headers:", Object.keys(req.headers))
      res.status(401).json({ message: "Not authorized, no token provided" })
    }
  } catch (error) {
    console.error("❌ Auth error details:", {
      message: error.message,
      name: error.name,
      token: token ? `${token.substring(0, 20)}...` : "No token",
    })

    if (error.name === "JsonWebTokenError") {
      res.status(401).json({ message: "Not authorized, invalid token" })
    } else if (error.name === "TokenExpiredError") {
      res.status(401).json({ message: "Not authorized, token expired" })
    } else {
      res.status(401).json({ message: "Not authorized, token verification failed" })
    }
  }
}

// Admin middleware
//
// Every admin endpoint passes through here, so this is also where a limited
// admin is held to the sections they were actually given. Doing it at the one
// choke point rather than per route is deliberate: the permission list has been
// on the user record for a long time while the endpoints ignored it, and the
// only thing standing between a blog editor and the order list was a sidebar
// that reads its permissions from localStorage -- which the same person can
// edit. See config/adminModuleScopes.js for the path-to-permission table.
export const admin = (req, res, next) => {
  try {
    if (!req.user || (req.user.isAdmin !== true && req.user.isSuperAdmin !== true)) {
      console.log("❌ Admin access denied - not an admin user:", req.user?.email)
      return res.status(403).json({ message: "Access denied - Admin privileges required" })
    }

    if (req.user.isSuperAdmin === true || req.user.adminPermissions?.fullAccess === true) {
      return next()
    }

    const required = permissionForPath(req.originalUrl)

    // Not a restricted area: the shared tools every section needs, such as
    // uploading an image for a blog post.
    if (!required) return next()

    if (req.user.adminPermissions?.[required] === true) return next()

    console.log(`❌ Permission denied for ${req.user.email} - missing: ${required} (${req.originalUrl})`)
    return res.status(403).json({
      message: "Access denied - You don't have permission to access this resource",
      requiredPermission: required,
    })
  } catch (error) {
    console.error("❌ Admin check error:", error)
    res.status(500).json({ message: "Server error in admin verification" })
  }
}
