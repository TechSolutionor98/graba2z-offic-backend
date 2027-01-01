import express from "express"
import asyncHandler from "express-async-handler"
import Product from "../models/productModel.js"
import Category from "../models/categoryModel.js"
import SubCategory from "../models/subCategoryModel.js"
import Brand from "../models/brandModel.js"
import Blog from "../models/blogModel.js"
import BlogCategory from "../models/blogCategoryModel.js"
import OfferPage from "../models/offerPageModel.js"
import GamingZonePage from "../models/gamingZonePageModel.js"
import config from "../config/config.js"

const router = express.Router()
const baseUrl = "https://www.grabatoz.ae"
const localePrefixes = ["/ae-en", "/ae-ar"]
const sitemapPaths = ["/sitemap.xml", "/ae-en/sitemap.xml", "/ae-ar/sitemap.xml"]
const robotsPaths = ["/robots.txt", "/ae-en/robots.txt", "/ae-ar/robots.txt"]
const indexNowKeyPaths = ["/:key.txt", "/ae-en/:key.txt", "/ae-ar/:key.txt"]

const formatDate = (date) => {
  const parsed = date ? new Date(date) : new Date()
  return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString()
}

const escapeXml = (unsafe) => {
  if (!unsafe) return ""
  return unsafe
    .toString()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;")
}

const normalizePath = (path = "") => {
  if (!path) return ""
  return path.startsWith("/") ? path : `/${path}`
}

const createRouteSlug = (value = "") => {
  return value
    .toString()
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
}

// Paths that must never appear in the sitemap.
//
// These are the flattened-name subcategory slugs ("electronics-&-home-home-
// appliances-irons-garment-steamers-dry-irons"). They are not real pages: the
// subcategory now lives at the short path (/product-category/electronics-home/
// dry-irons), and the long form was only ever produced by an older build of
// buildSubcategoryPath that joined the whole ancestor chain into one segment.
// Left in, they stay in the index forever as duplicates of the real pages, so
// they are dropped here regardless of what the database still holds.
const EXCLUDED_PATHS = new Set([
  "/product-category/electronics-home/electronics-&-home-home-appliances-irons-garment-steamers-dry-irons",
  "/product-category/electronics-home/electronics-&-home-home-appliances-irons-garment-steamers-garment-fabric-steamers",
  "/product-category/electronics-home/electronics-&-home-home-appliances-irons-garment-steamers-steam-irons",
  "/product-category/electronics-home/electronics-&-home-home-appliances-water-dispensers-purifiers-gravity-countertop-purifiers",
  "/product-category/electronics-home/electronics-&-home-home-appliances-water-dispensers-purifiers-hot-cold-water-dispensers",
  "/product-category/electronics-home/electronics-&-home-home-appliances-water-dispensers-purifiers-uv-ro-water-purifiers",
  "/product-category/electronics-home/electronics-&-home-personal-care-oral-care-appliances-electric-toothbrushes",
  "/product-category/electronics-home/electronics-&-home-personal-care-oral-care-appliances-oral-irrigators",
  "/product-category/electronics-home/electronics-&-home-personal-care-oral-care-appliances-water-flossers",
  "/product-category/electronics-home/electronics-&-home-personal-care-shavers-trimmers-shavers",
  "/product-category/electronics-home/electronics-&-home-personal-care-shavers-trimmers-trimmers",
])

const isExcludedPath = (path = "") => {
  const normalized = normalizePath(path)
  if (EXCLUDED_PATHS.has(normalized)) return true
  // The same slug can arrive with a locale prefix already attached.
  const bare = normalized.replace(/^\/ae-(en|ar)(?=\/)/, "")
  return EXCLUDED_PATHS.has(bare)
}

const withLocales = (path = "") => {
  const normalizedPath = normalizePath(path)
  return localePrefixes.map((prefix) => `${prefix}${normalizedPath}`)
}

const toId = (value) => {
  if (!value) return null
  if (typeof value === "object" && value._id) return String(value._id)
  return String(value)
}

const buildSubcategoryPath = (subCategory, categorySlugById, subById) => {
  const categoryId = toId(subCategory.category)
  const categorySlug = categorySlugById.get(categoryId)
  if (!categorySlug) return null

  const segments = []
  const seen = new Set()
  let current = subCategory

  while (current) {
    const currentId = toId(current._id)
    if (!currentId || seen.has(currentId)) return null
    seen.add(currentId)

    const routeSlug = createRouteSlug(current.name) || createRouteSlug(current.slug)
    if (!routeSlug) return null
    segments.unshift(routeSlug)

    const parentId = toId(current.parentSubCategory)
    if (!parentId) break
    current = subById.get(parentId)
  }

  if (segments.length === 0) return null
  return `/product-category/${categorySlug}/${segments.join("/")}`
}

const toUrlNode = (loc, lastmod, changefreq, priority) => {
  return `  <url>
    <loc>${escapeXml(loc)}</loc>
    <lastmod>${formatDate(lastmod)}</lastmod>
    <changefreq>${changefreq}</changefreq>
    <priority>${priority}</priority>
  </url>
`
}

const buildSitemapXml = async () => {
  const [products, categories, subCategories, brands, blogs, blogCategories, offerPages, gamingZonePages] =
    await Promise.all([
      Product.find({ isActive: true, isDeleted: { $ne: true } }).select("slug updatedAt").lean(),
      Category.find({ isActive: true, isDeleted: { $ne: true } }).select("_id slug name updatedAt").lean(),
      SubCategory.find({ isActive: true, isDeleted: { $ne: true } })
        .select("_id slug name updatedAt category parentSubCategory")
        .lean(),
      Brand.find({ isActive: true, isDeleted: { $ne: true } }).select("slug name updatedAt").lean(),
      Blog.find({ status: "published" }).select("slug updatedAt").lean(),
      BlogCategory.find({ isActive: true }).select("_id slug updatedAt").lean(),
      OfferPage.find({ isActive: true }).select("slug updatedAt").lean(),
      GamingZonePage.find({ isActive: true }).select("slug updatedAt").lean(),
    ])

  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
        xsi:schemaLocation="http://www.sitemaps.org/schemas/sitemap/0.9
        http://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd">
`

  const emitted = new Set()
  const addEntry = ({ path, lastmod, changefreq = "weekly", priority = "0.6", includeLocales = true }) => {
    if (isExcludedPath(path)) return
    const localizedPaths = includeLocales ? withLocales(path) : [normalizePath(path)]

    for (const localizedPath of localizedPaths) {
      const loc = `${baseUrl}${localizedPath}`
      if (emitted.has(loc)) continue
      emitted.add(loc)
      xml += toUrlNode(loc, lastmod, changefreq, priority)
    }
  }

  // Root redirects to /ae-en in the app, so keep localized homepages as canonical sitemap entries.
  const staticPages = [
    { path: "", priority: "1.0", changefreq: "daily" },
    { path: "/shop", priority: "0.9", changefreq: "daily" },
    { path: "/product-category", priority: "0.9", changefreq: "daily" },
    { path: "/about", priority: "0.8", changefreq: "monthly", includeLocales: false },
    { path: "/contact", priority: "0.8", changefreq: "monthly", includeLocales: false },
    { path: "/cart", priority: "0.6", changefreq: "weekly" },
    { path: "/track-order", priority: "0.6", changefreq: "weekly", includeLocales: false },
    // Blogs carry no country/language prefix, so this one is emitted as-is.
    { path: "/blogs", priority: "0.8", changefreq: "daily", includeLocales: false },
    { path: "/privacy-policy", priority: "0.5", changefreq: "yearly", includeLocales: false },
    { path: "/terms-conditions", priority: "0.5", changefreq: "yearly", includeLocales: false },
    { path: "/delivery-terms", priority: "0.6", changefreq: "monthly", includeLocales: false },
    { path: "/disclaimer-policy", priority: "0.5", changefreq: "yearly", includeLocales: false },
    { path: "/cookies-policy", priority: "0.5", changefreq: "yearly", includeLocales: false },
    { path: "/refund-return", priority: "0.5", changefreq: "yearly", includeLocales: false },
    { path: "/voucher-terms", priority: "0.5", changefreq: "yearly", includeLocales: false },
    { path: "/referral-program-terms", priority: "0.5", changefreq: "yearly", includeLocales: false },
    { path: "/grabian-points-terms", priority: "0.5", changefreq: "yearly", includeLocales: false },
    { path: "/bulk-purchase", priority: "0.6", changefreq: "monthly" },
    { path: "/green-friday-promotional", priority: "0.7", changefreq: "weekly" },
  ]

  for (const page of staticPages) {
    addEntry({
      path: page.path,
      lastmod: new Date(),
      changefreq: page.changefreq,
      priority: page.priority,
      includeLocales: page.includeLocales !== false,
    })
  }

  for (const product of products) {
    if (!product.slug) continue
    // Percent-encode so a stray "?" or ":" in a slug cannot break the URL.
    // Clean slugs are unaffected, and the product lookup decodes before matching.
    addEntry({
      path: `/product/${encodeURIComponent(product.slug)}`,
      lastmod: product.updatedAt,
      changefreq: "weekly",
      priority: "0.8",
    })
  }

  const categorySlugById = new Map(
    categories
      .map((category) => [toId(category._id), createRouteSlug(category.slug) || createRouteSlug(category.name)])
      .filter(([, slug]) => Boolean(slug)),
  )
  const subById = new Map(subCategories.map((s) => [toId(s._id), s]))

  for (const category of categories) {
    const categoryPathSlug = createRouteSlug(category.slug) || createRouteSlug(category.name)
    if (!categoryPathSlug) continue
    addEntry({
      path: `/product-category/${categoryPathSlug}`,
      lastmod: category.updatedAt,
      changefreq: "weekly",
      priority: "0.7",
    })
  }

  for (const subCategory of subCategories) {
    const subPath = buildSubcategoryPath(subCategory, categorySlugById, subById)
    if (!subPath) continue
    addEntry({
      path: subPath,
      lastmod: subCategory.updatedAt,
      changefreq: "weekly",
      priority: "0.6",
    })
  }

  for (const brand of brands) {
    const brandToken = brand.slug || brand.name
    if (!brandToken) continue
    addEntry({
      path: `/shop?brand=${encodeURIComponent(brandToken)}`,
      lastmod: brand.updatedAt,
      changefreq: "weekly",
      priority: "0.7",
    })
  }

  // One post, one URL. Emitting /ae-en/blogs/x and /ae-ar/blogs/x would be two
  // sitemap entries for a page that only exists at /blogs/x.
  for (const blog of blogs) {
    if (!blog.slug) continue
    addEntry({
      path: `/blogs/${blog.slug}`,
      lastmod: blog.updatedAt,
      changefreq: "monthly",
      priority: "0.6",
      includeLocales: false,
    })
  }

  for (const blogCategory of blogCategories) {
    if (!blogCategory._id) continue
    addEntry({
      path: `/blogs?category=${encodeURIComponent(String(blogCategory._id))}`,
      lastmod: blogCategory.updatedAt,
      changefreq: "weekly",
      priority: "0.6",
      includeLocales: false,
    })
  }

  for (const offerPage of offerPages) {
    if (!offerPage.slug) continue
    addEntry({
      path: `/offers/${offerPage.slug}`,
      lastmod: offerPage.updatedAt,
      changefreq: "weekly",
      priority: "0.7",
    })
  }

  for (const gamingZonePage of gamingZonePages) {
    if (!gamingZonePage.slug) continue
    addEntry({
      path: `/gaming-zone/${gamingZonePage.slug}`,
      lastmod: gamingZonePage.updatedAt,
      changefreq: "weekly",
      priority: "0.7",
    })
  }

  xml += "</urlset>"
  return xml
}

const sendSitemap = async (req, res) => {
  try {
    const xml = await buildSitemapXml()

    res.set({
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
      Pragma: "no-cache",
      Expires: "0",
    })

    res.send(xml)
  } catch (error) {
    console.error("Sitemap generation error:", error)
    res.status(500).send("Error generating sitemap")
  }
}

const sendRobots = (req, res) => {
  const robotsText = `User-agent: *
Disallow:
Sitemap: ${baseUrl}/sitemap.xml
`

  res.set({
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    Pragma: "no-cache",
    Expires: "0",
  })

  res.send(robotsText)
}

// @desc    Generate sitemap.xml
// @route   GET /sitemap.xml
// @access  Public
router.get(
  sitemapPaths,
  asyncHandler(sendSitemap),
)

router.get(robotsPaths, sendRobots)

router.get(indexNowKeyPaths, (req, res, next) => {
  const expectedKey = config.INDEXNOW_KEY
  if (req.params.key === expectedKey) {
    res.set({
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    })
    return res.send(expectedKey)
  }
  next()
})

export default router
