/**
 * Which admin permission each part of the API belongs to.
 *
 * The permission list on a user has always existed, but until now almost
 * nothing read it: only eight of the seventy-odd route files called
 * checkPermission, and the admin sidebar decided what to show from a copy of
 * the permissions kept in localStorage. So a limited admin was limited only in
 * what they were shown. The endpoints themselves accepted any admin, and the
 * localStorage copy is editable by the person it is meant to restrict.
 *
 * Rather than add a guard to every route by hand and miss some, the `admin`
 * middleware -- which every admin endpoint already goes through -- looks the
 * request up here. One table, one place to audit, and a route added tomorrow is
 * covered the moment its mount path is listed.
 *
 * Longest prefix wins, so "/api/admin/orders" is matched before "/api/admin".
 * A path that is not listed stays open to any admin: those are the shared tools
 * (uploads, media, theme) that every section needs, and the public endpoints
 * that never reach this check at all. Narrow a path by listing it, never by
 * assuming it is covered.
 */
const ADMIN_MODULE_SCOPES = {
  // Catalogue
  "/api/products": "products",
  "/api/products/admin/inventory": "inventory",
  "/api/product-system-options": "products",
  "/api/product-payment-methods": "products",
  "/api/price-adjustment": "stockAdjustment",
  "/api/categories": "categories",
  "/api/subcategories": "subcategories",
  "/api/brands": "brands",
  "/api/volumes": "volumes",
  "/api/warranty": "warranty",
  "/api/colors": "colors",
  "/api/units": "units",
  "/api/sizes": "sizes",
  "/api/tax": "tax",

  // Trade
  "/api/orders": "orders",
  "/api/admin/orders": "orders",
  "/api/coupons": "coupons",
  "/api/delivery-charges": "deliveryCharges",
  "/api/payment-charges": "deliveryCharges",
  "/api/country-payment-methods": "settings",
  "/api/app-discounts": "appDiscounts",
  "/api/loyalty": "loyalty",
  "/api/referrals": "referrals",

  // People
  "/api/users": "users",
  "/api/admin/users": "users",
  "/api/reviews": "reviews",
  "/api/admin/reviews": "reviews",

  // Content
  "/api/blogs": "blogs",
  "/api/blog-categories": "blogs",
  "/api/blog-brands": "blogs",
  "/api/blog-topics": "blogs",
  "/api/blog-comments": "blogs",
  "/api/blog-ratings": "blogs",
  "/api/blog-dashboard": "blogs",
  "/api/banners": "banners",
  "/api/banner-cards": "banners",
  "/api/home-sections": "homeSections",
  "/api/custom-slider-items": "homeSections",
  "/api/homepage": "homeSections",
  "/api/popup-settings": "homeSections",
  "/api/offer-pages": "offerPages",
  "/api/offer-brands": "offerPages",
  "/api/offer-categories": "offerPages",
  "/api/offer-products": "offerPages",
  "/api/gaming-zone-pages": "gamingZone",
  "/api/gaming-zone-brands": "gamingZone",
  "/api/gaming-zone-categories": "gamingZone",

  // Search and discovery
  "/api/seo-pages": "seoSettings",
  "/api/redirects": "seoSettings",
  "/api/indexnow": "seoSettings",
  "/api/google-merchant": "seoSettings",
  "/api/admin/seo-unlock": "seoSettings",
  "/api/static-page-translations": "seoSettings",

  // Messaging
  "/api/email-templates": "emailTemplates",
  "/api/newsletter": "newsletter",
  "/api/campaigns": "newsletter",
  "/api/notifications": "pushNotifications",
  "/api/whatsapp": "whatsapp",
  "/api/request-callback": "requestCallbacks",
  "/api/back-in-stock": "notifyMe",
  "/api/bulk-purchase": "bulkPurchase",
  "/api/admin/quotations": "bulkPurchase",
  "/api/buyer-protection": "buyerProtection",

  // Operations
  "/api/admin/stats": "dashboard",
  "/api/reports": "dashboard",
  "/api/cache": "cache",
  "/api/settings": "settings",
  "/api/theme": "settings",
  "/api/admin/arabic-conversion": "settings",
}

// Longest first, so a specific sub-path is tested before the mount it sits under.
const SCOPE_ENTRIES = Object.entries(ADMIN_MODULE_SCOPES).sort((a, b) => b[0].length - a[0].length)

/**
 * The permission a request needs, or null when the path is not restricted.
 *
 * Matching is on a path boundary: "/api/users" must not claim "/api/users-export".
 */
export const permissionForPath = (url = "") => {
  const path = String(url).split("?")[0].replace(/\/+$/, "") || "/"
  const match = SCOPE_ENTRIES.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`))
  return match ? match[1] : null
}

export default ADMIN_MODULE_SCOPES
