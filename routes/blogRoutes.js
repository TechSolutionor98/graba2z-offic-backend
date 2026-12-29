import express from "express"
import jwt from "jsonwebtoken"
import User from "../models/userModel.js"
import asyncHandler from "express-async-handler"
import mongoose from "mongoose"
import Blog from "../models/blogModel.js"
import BlogCategory from "../models/blogCategoryModel.js"
import BlogTopic from "../models/blogTopicModel.js"
import BlogBrand from "../models/blogBrandModel.js"
import { protect, admin } from "../middleware/authMiddleware.js"
import { logActivity } from "../middleware/permissionMiddleware.js"
import { cacheMiddleware, invalidateCache } from "../middleware/cacheMiddleware.js"
import { submitBlog } from "../services/indexNowService.js"
import {
  buildBlogArabicPayload,
  shouldAutoTranslateArabic,
  toTagArray,
  translatePlainTextToArabic,
  translateTagListToArabic,
} from "../utils/blogArabicTranslation.js"

const router = express.Router()

const toBool = (value) => String(value).toLowerCase() === "true"

const BLOG_STATUSES = ["draft", "published", "archived"]

// Upper bound on one bulk request. The admin list selects a page at a time, so
// this is only a guard against a runaway request.
const BULK_LIMIT = 200

// The unique, well-formed ids out of whatever the client sent.
const parseBulkIds = (rawIds) => {
  if (!Array.isArray(rawIds)) return []
  const ids = rawIds.map((id) => String(id)).filter((id) => mongoose.Types.ObjectId.isValid(id))
  return [...new Set(ids)]
}

const stripHtml = (html = "") =>
  String(html)
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()

const containsArabic = (value) => /[\u0600-\u06FF]/.test(String(value || ""))

const shouldBackfillArabicBlog = (blogDoc) => {
  if (!blogDoc) return false

  const tagsAr = toTagArray(blogDoc.tagsAr)
  const hasArabicTags = tagsAr.length > 0 && tagsAr.some((tag) => containsArabic(tag))

  return (
    !containsArabic(blogDoc.blogNameAr) ||
    !containsArabic(blogDoc.titleAr) ||
    !containsArabic(blogDoc.postedByAr) ||
    !containsArabic(blogDoc.descriptionAr) ||
    !hasArabicTags
  )
}

const ensureArabicBlogFields = async (blogDoc) => {
  if (!shouldBackfillArabicBlog(blogDoc)) return blogDoc

  const arPayload = await buildBlogArabicPayload({
    blogName: blogDoc.blogName,
    title: blogDoc.title,
    postedBy: blogDoc.postedBy,
    description: blogDoc.description,
    metaTitle: blogDoc.metaTitle,
    metaDescription: blogDoc.metaDescription,
    tags: blogDoc.tags,
  })

  Object.assign(blogDoc, arPayload)
  await blogDoc.save()
  return blogDoc
}

const toSummaryBlog = (blog) => {
  const source = blog?.toObject ? blog.toObject() : blog
  return {
    ...source,
    description: stripHtml(source?.description || "").slice(0, 320),
    descriptionAr: stripHtml(source?.descriptionAr || "").slice(0, 320),
  }
}

const parseSort = (sortValue) => {
  if (!sortValue || typeof sortValue !== "string") {
    return { createdAt: -1 }
  }

  const field = sortValue.startsWith("-") ? sortValue.slice(1) : sortValue
  const order = sortValue.startsWith("-") ? -1 : 1
  const normalizedField = field === "publishedAt" ? "createdAt" : field
  return { [normalizedField]: order }
}

// Ensure all blog models are registered (lazy initialization)
let modelsInitialized = false
const ensureModelsInitialized = () => {
  if (!modelsInitialized) {
    // Access the models to trigger lazy initialization
    // This registers them on the blog connection
    try {
      BlogCategory.find
      BlogTopic.find
      BlogBrand.find
      modelsInitialized = true
    } catch (err) {
      console.error("Error initializing blog models:", err.message)
    }
  }
}

// @desc    Get featured blogs
// @route   GET /api/blogs/featured
// @access  Public
router.get(
  "/featured",
  asyncHandler(async (req, res) => {
    ensureModelsInitialized() // Ensure models are registered before populate
    
    const featuredBlogs = await Blog.find({ 
      status: "published", 
      featured: true 
    })
      .populate("blogCategory", "name nameAr slug")
      .populate("topic", "name nameAr slug color")
      .populate("brand", "name nameAr slug logo")
      .sort({ createdAt: -1 })
      .limit(10)

    res.json(featuredBlogs)
  }),
)

// @desc    Get trending blogs
// @route   GET /api/blogs/trending
// @access  Public
router.get(
  "/trending",
  cacheMiddleware("blogs", { keyPrefix: "trending", ttl: 300 }),
  asyncHandler(async (req, res) => {
    ensureModelsInitialized() // Ensure models are registered before populate
    
    const { limit = 20, summary = "false" } = req.query
    const isSummary = toBool(summary)
    
    let trendingQuery = Blog.find({ 
      status: "published", 
      trending: true 
    })
      .populate("blogCategory", "name nameAr slug")
      .populate("topic", "name nameAr slug color")
      .populate("brand", "name nameAr slug logo")
      .sort({ createdAt: -1 })
      .limit(parseInt(limit))

    if (isSummary) {
      trendingQuery = trendingQuery
        .select(
          "blogName blogNameAr title titleAr slug status featured trending blogCategory mainCategory subCategory1 subCategory2 subCategory3 subCategory4 topic brand mainImage readMinutes postedBy postedByAr description descriptionAr metaTitle metaTitleAr metaDescription metaDescriptionAr tags tagsAr views likes shares createdAt updatedAt",
        )
        .lean()
    }

    const trendingBlogs = await trendingQuery

    res.json(isSummary ? trendingBlogs.map(toSummaryBlog) : trendingBlogs)
  }),
)

// @desc    Get all blogs
// @route   GET /api/blogs
// @access  Public
router.get(
  "/",
  cacheMiddleware("blogs", { keyPrefix: "list", ttl: 300 }),
  asyncHandler(async (req, res) => {
    ensureModelsInitialized() // Ensure models are registered before populate
    
    const { status, category, topic, search, page = 1, limit = 10, summary = "false", sort } = req.query
    const isSummary = toBool(summary)

    const query = {}

    // Filter by status
    if (status && status !== "all") {
      query.status = status
    }

    // Filter by category
    if (category && category !== "all") {
      query.blogCategory = category
    }

    // Filter by topic
    if (topic && topic !== "all") {
      query.topic = topic
    }

    // Search functionality
    if (search) {
      query.$or = [
        { title: { $regex: search, $options: "i" } },
        { titleAr: { $regex: search, $options: "i" } },
        { description: { $regex: search, $options: "i" } },
        { descriptionAr: { $regex: search, $options: "i" } },
        { tags: { $in: [new RegExp(search, "i")] } },
        { tagsAr: { $in: [new RegExp(search, "i")] } },
      ]
    }

    let blogsQuery = Blog.find(query)
      .populate("blogCategory", "name nameAr slug")
      .populate("topic", "name nameAr slug color")
      .populate("brand", "name nameAr slug logo")
      .sort(parseSort(sort))
      .limit(limit * 1)
      .skip((page - 1) * limit)

    if (isSummary) {
      blogsQuery = blogsQuery
        .select(
          "blogName blogNameAr title titleAr slug status featured trending blogCategory mainCategory subCategory1 subCategory2 subCategory3 subCategory4 topic brand mainImage readMinutes postedBy postedByAr description descriptionAr metaTitle metaTitleAr metaDescription metaDescriptionAr tags tagsAr views likes shares createdAt updatedAt",
        )
        .lean()
    }

    const blogs = await blogsQuery
    const total = await Blog.countDocuments(query)
    
    const currentPage = parseInt(page)
    const itemsPerPage = parseInt(limit)
    const totalPages = Math.ceil(total / itemsPerPage)

    res.json({
      blogs: isSummary ? blogs.map(toSummaryBlog) : blogs,
      pagination: {
        current: currentPage,
        total: totalPages,
        hasNext: currentPage < totalPages,
        hasPrev: currentPage > 1,
        totalBlogs: total
      }
    })
  }),
)

// @desc    Get single blog
// @route   GET /api/blogs/:id
// @access  Public
router.get(
  "/:id",
  asyncHandler(async (req, res) => {
    ensureModelsInitialized() // Ensure models are registered before populate
    
    // Validate ObjectId format
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400)
      throw new Error("Invalid blog ID format")
    }
    
    const blog = await Blog.findByIdAndUpdate(
      req.params.id,
      { $inc: { views: 1 } },
      { new: true },
    )
      .populate("blogCategory", "name nameAr slug")
      .populate("topic", "name nameAr slug color")
      .populate("brand", "name nameAr slug logo")

    if (!blog) {
      res.status(404)
      throw new Error("Blog not found")
    }

    await ensureArabicBlogFields(blog)

    res.json(blog)
  }),
)

// @desc    Get blog by slug
// @route   GET /api/blogs/slug/:slug
// @access  Public (drafts only with a valid admin token + ?preview=1)
// The admin editor loads a draft through this same URL, so the status filter
// is skipped only when the request carries ?preview=1 AND a valid admin JWT.
// Everyone else -- crawlers, shared links, curious visitors -- only ever sees
// published posts.
router.get(
  "/slug/:slug",
  asyncHandler(async (req, res) => {
    ensureModelsInitialized() // Ensure models are registered before populate

    const query = { slug: req.params.slug }

    if (req.query.preview === "1" && req.headers.authorization) {
      const token = req.headers.authorization.replace("Bearer ", "")
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET)
        const user = await User.findById(decoded.id).select("role isAdmin isSuperAdmin")
        const isStaff = user && (user.isAdmin || user.isSuperAdmin || ["admin", "superadmin"].includes(user.role))
        if (isStaff) {
          req.isAdminPreview = true
        }
      } catch (_) {
        // invalid token: public view
      }
    }

    if (!req.isAdminPreview) query.status = "published"

    const blog = await Blog.findOneAndUpdate(
      query,
      { $inc: { views: 1 } },
      { new: true },
    )
      .populate("blogCategory", "name nameAr slug")
      .populate("topic", "name nameAr slug color")
      .populate("brand", "name nameAr slug logo")

    if (!blog) {
      res.status(404)
      throw new Error("Blog not found")
    }

    await ensureArabicBlogFields(blog)

    res.json(blog)
  }),
)

// @desc    Create new blog
// @route   POST /api/blogs
// @access  Private/Admin
router.post(
  "/",
  protect,
  admin,
  asyncHandler(async (req, res) => {
    ensureModelsInitialized() // Ensure models are registered before populate
    
    const {
      blogName,
      title,
      slug,
      status,
      featured,
      trending,
      blogCategory,
      mainCategory,
      subCategory1,
      subCategory2,
      subCategory3,
      subCategory4,
      topic,
      brand,
      mainImage,
      additionalImage,
      readMinutes,
      postedBy,
      description,
      metaTitle,
      metaDescription,
      schema,
      tags,
      autoTranslateArabic,
    } = req.body

    // Check if slug already exists
    const existingBlog = await Blog.findOne({ slug })
    if (existingBlog) {
      res.status(400)
      throw new Error("Slug already exists")
    }

    const basePayload = {
      blogName,
      title,
      slug,
      status,
      featured: featured || false,
      trending: trending || false,
      blogCategory: blogCategory || null,
      topic: topic || null,
      brand: brand || null,
      mainImage,
      additionalImage,
      readMinutes,
      postedBy,
      description,
      metaTitle,
      metaDescription,
      // The request still calls it `schema`; the column is `schemaMarkup`.
      schemaMarkup: schema,
      tags: toTagArray(tags),
    }

    const arPayload = shouldAutoTranslateArabic(autoTranslateArabic)
      ? await buildBlogArabicPayload(basePayload)
      : {}

    const blog = new Blog({
      ...basePayload,
      ...arPayload,
    })

    const createdBlog = await blog.save()

    if (createdBlog.status === "published") {
      submitBlog(createdBlog, "create", req.user?._id).catch(err => console.error("IndexNow error:", err))
    }

    // Populate the created blog before returning
    const populatedBlog = await Blog.findById(createdBlog._id)
      .populate("blogCategory", "name nameAr slug")
      .populate("topic", "name nameAr slug color")
      .populate("brand", "name nameAr slug")

    // Log activity
    if (req.user) {
      await logActivity({
        user: req.user,
        action: "CREATE",
        module: "BLOGS",
        description: `Created blog: ${title}`,
        targetId: createdBlog._id.toString(),
        targetName: title,
        newData: { title, slug, status },
        req,
      })
    }
    
    await invalidateCache(["blogs", "blogCategories", "blogTopics", "blogBrands"])

    res.status(201).json(populatedBlog)
  }),
)

// @desc    Update blog
// @route   PUT /api/blogs/:id
// @access  Private/Admin
router.put(
  "/:id",
  protect,
  admin,
  asyncHandler(async (req, res) => {
    ensureModelsInitialized() // Ensure models are registered before populate
    
    // Validate ObjectId format
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400)
      throw new Error("Invalid blog ID format")
    }
    
    const blog = await Blog.findById(req.params.id)

    if (!blog) {
      res.status(404)
      throw new Error("Blog not found")
    }

    const {
      blogName,
      title,
      slug,
      status,
      featured,
      trending,
      blogCategory,
      mainCategory,
      subCategory1,
      subCategory2,
      subCategory3,
      subCategory4,
      topic,
      brand,
      mainImage,
      additionalImage,
      readMinutes,
      postedBy,
      description,
      metaTitle,
      metaDescription,
      schema,
      tags,
      autoTranslateArabic,
    } = req.body

    // Update blog fields
    blog.blogName = blogName ?? blog.blogName
    blog.title = title ?? blog.title
    blog.slug = slug ?? blog.slug
    blog.status = status ?? blog.status
    blog.featured = featured !== undefined ? featured : blog.featured
    blog.trending = trending !== undefined ? trending : blog.trending
    blog.blogCategory = blogCategory ?? blog.blogCategory
    blog.topic = topic ?? blog.topic
    blog.brand = brand ?? blog.brand
    blog.mainImage = mainImage ?? blog.mainImage
    blog.additionalImage = additionalImage ?? blog.additionalImage
    blog.readMinutes = readMinutes ?? blog.readMinutes
    blog.postedBy = postedBy ?? blog.postedBy
    blog.description = description ?? blog.description
    blog.metaTitle = metaTitle ?? blog.metaTitle
    blog.metaDescription = metaDescription ?? blog.metaDescription
    // Never `blog.schema = ...`: that is the document's own Schema object.
    if (schema !== undefined) blog.schemaMarkup = schema
    blog.tags = tags !== undefined ? toTagArray(tags) : blog.tags

    if (shouldAutoTranslateArabic(autoTranslateArabic)) {
      const arPayload = await buildBlogArabicPayload({
        blogName: blog.blogName,
        title: blog.title,
        postedBy: blog.postedBy,
        description: blog.description,
        metaTitle: blog.metaTitle,
        metaDescription: blog.metaDescription,
        tags: blog.tags,
      })
      Object.assign(blog, arPayload)
    }

    const updatedBlog = await blog.save()

    if (updatedBlog.status === "published") {
      submitBlog(updatedBlog, "update", req.user?._id).catch(err => console.error("IndexNow error:", err))
    }

    // Populate the updated blog before returning
    const populatedBlog = await Blog.findById(updatedBlog._id)
      .populate("blogCategory", "name nameAr slug")
      .populate("topic", "name nameAr slug color")
      .populate("brand", "name nameAr slug logo")

    // Log activity
    if (req.user) {
      await logActivity({
        user: req.user,
        action: "UPDATE",
        module: "BLOGS",
        description: `Updated blog: ${updatedBlog.title}`,
        targetId: updatedBlog._id.toString(),
        targetName: updatedBlog.title,
        newData: { title: updatedBlog.title, status: updatedBlog.status },
        req,
      })
    }
    
    await invalidateCache(["blogs", "blogCategories", "blogTopics", "blogBrands"])

    res.json(populatedBlog)
  }),
)

// @desc    Update blog status
// @route   PATCH /api/blogs/:id/status
// @access  Private/Admin
router.patch(
  "/:id/status",
  protect,
  admin,
  asyncHandler(async (req, res) => {
    // Validate ObjectId format
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400)
      throw new Error("Invalid blog ID format")
    }
    
    const { status } = req.body

    const blog = await Blog.findByIdAndUpdate(req.params.id, { status }, { new: true })
      .populate("blogCategory", "name nameAr slug")
      .populate("topic", "name nameAr slug color")
      .populate("brand", "name nameAr slug")

    if (!blog) {
      res.status(404)
      throw new Error("Blog not found")
    }

    await invalidateCache(["blogs", "blogCategories", "blogTopics", "blogBrands"])

    if (blog.status === "published") {
      submitBlog(blog, "update", req.user?._id).catch(err => console.error("IndexNow error:", err))
    }

    res.json(blog)
  }),
)

// @desc    Change the status of several blogs at once
// @route   POST /api/blogs/bulk-status
// @access  Private/Admin
router.post(
  "/bulk-status",
  protect,
  admin,
  asyncHandler(async (req, res) => {
    const ids = parseBulkIds(req.body?.ids)
    const { status } = req.body || {}

    if (ids.length === 0) {
      res.status(400)
      throw new Error("Select at least one blog")
    }
    if (ids.length > BULK_LIMIT) {
      res.status(400)
      throw new Error(`You can update at most ${BULK_LIMIT} blogs at a time`)
    }
    if (!BLOG_STATUSES.includes(status)) {
      res.status(400)
      throw new Error("Invalid blog status")
    }

    // Only the blogs that are not already in the requested status are touched,
    // so the count reported back is the number that actually changed.
    const targets = await Blog.find({ _id: { $in: ids }, status: { $ne: status } }).select("title slug status")

    if (targets.length > 0) {
      await Blog.updateMany({ _id: { $in: targets.map((blog) => blog._id) } }, { $set: { status } })

      if (status === "published") {
        targets.forEach((blog) => {
          submitBlog({ slug: blog.slug, status }, "update", req.user?._id).catch((err) =>
            console.error("IndexNow error:", err),
          )
        })
      }

      if (req.user) {
        await logActivity({
          user: req.user,
          action: "STATUS_CHANGE",
          module: "BLOGS",
          description: `Bulk changed ${targets.length} blog(s) to ${status}`,
          newData: { status, blogs: targets.map((blog) => ({ id: blog._id.toString(), title: blog.title })) },
          req,
        })
      }

      await invalidateCache(["blogs", "blogCategories", "blogTopics", "blogBrands"])
    }

    res.json({
      message: `${targets.length} blog(s) set to ${status}`,
      updated: targets.length,
      unchanged: ids.length - targets.length,
    })
  }),
)

// @desc    Delete several blogs at once
// @route   POST /api/blogs/bulk-delete
// @access  Private/Admin
router.post(
  "/bulk-delete",
  protect,
  admin,
  asyncHandler(async (req, res) => {
    const ids = parseBulkIds(req.body?.ids)

    if (ids.length === 0) {
      res.status(400)
      throw new Error("Select at least one blog")
    }
    if (ids.length > BULK_LIMIT) {
      res.status(400)
      throw new Error(`You can delete at most ${BULK_LIMIT} blogs at a time`)
    }

    const targets = await Blog.find({ _id: { $in: ids } }).select("title slug status")

    if (targets.length > 0) {
      await Blog.deleteMany({ _id: { $in: targets.map((blog) => blog._id) } })

      targets.forEach((blog) => {
        submitBlog(blog, "delete", req.user?._id).catch((err) => console.error("IndexNow error:", err))
      })

      if (req.user) {
        await logActivity({
          user: req.user,
          action: "DELETE",
          module: "BLOGS",
          description: `Bulk deleted ${targets.length} blog(s)`,
          previousData: { blogs: targets.map((blog) => ({ id: blog._id.toString(), title: blog.title, slug: blog.slug })) },
          req,
        })
      }

      await invalidateCache(["blogs", "blogCategories", "blogTopics", "blogBrands"])
    }

    res.json({
      message: `${targets.length} blog(s) deleted`,
      deleted: targets.length,
      notFound: ids.length - targets.length,
    })
  }),
)

// @desc    Quick edit: change a blog's listing fields without touching its content
// @route   PATCH /api/blogs/:id/quick-edit
// @access  Private/Admin
router.patch(
  "/:id/quick-edit",
  protect,
  admin,
  asyncHandler(async (req, res) => {
    ensureModelsInitialized() // Ensure models are registered before populate

    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400)
      throw new Error("Invalid blog ID format")
    }

    const blog = await Blog.findById(req.params.id)

    if (!blog) {
      res.status(404)
      throw new Error("Blog not found")
    }

    const body = req.body || {}
    const has = (field) => Object.prototype.hasOwnProperty.call(body, field)
    const previous = { title: blog.title, slug: blog.slug, status: blog.status }

    if (has("title")) {
      const title = String(body.title || "").trim()
      if (!title) {
        res.status(400)
        throw new Error("Title is required")
      }
      if (title !== blog.title) {
        blog.title = title
        blog.titleAr = await translatePlainTextToArabic(title)
      }
    }

    if (has("slug")) {
      const slug = String(body.slug || "")
        .trim()
        .replace(/^\/+|\/+$/g, "")
      if (!slug) {
        res.status(400)
        throw new Error("Slug is required")
      }
      if (slug !== blog.slug) {
        const slugTaken = await Blog.exists({ slug, _id: { $ne: blog._id } })
        if (slugTaken) {
          res.status(400)
          throw new Error("Slug already exists")
        }
        blog.slug = slug
      }
    }

    if (has("status")) {
      if (!BLOG_STATUSES.includes(body.status)) {
        res.status(400)
        throw new Error("Invalid blog status")
      }
      blog.status = body.status
    }

    if (has("blogCategory")) {
      if (!body.blogCategory || !mongoose.Types.ObjectId.isValid(body.blogCategory)) {
        res.status(400)
        throw new Error("Blog Category is required")
      }
      blog.blogCategory = body.blogCategory
    }

    // Topic and brand are optional, so an empty value clears them.
    for (const field of ["topic", "brand"]) {
      if (!has(field)) continue
      if (body[field] && !mongoose.Types.ObjectId.isValid(body[field])) {
        res.status(400)
        throw new Error(`Invalid ${field}`)
      }
      blog[field] = body[field] || null
    }

    if (has("postedBy")) {
      const postedBy = String(body.postedBy || "").trim()
      if (!postedBy) {
        res.status(400)
        throw new Error("Posted By is required")
      }
      if (postedBy !== blog.postedBy) {
        blog.postedBy = postedBy
        blog.postedByAr = await translatePlainTextToArabic(postedBy)
      }
    }

    if (has("readMinutes")) {
      const readMinutes = Number(body.readMinutes)
      if (!Number.isFinite(readMinutes) || readMinutes < 1) {
        res.status(400)
        throw new Error("Read minutes must be at least 1")
      }
      blog.readMinutes = Math.round(readMinutes)
    }

    if (has("tags")) {
      const tags = toTagArray(body.tags)
      if (tags.join("\n") !== toTagArray(blog.tags).join("\n")) {
        blog.tags = tags
        blog.tagsAr = await translateTagListToArabic(tags)
      }
    }

    if (has("featured")) blog.featured = Boolean(body.featured)
    if (has("trending")) blog.trending = Boolean(body.trending)

    const updatedBlog = await blog.save()

    if (updatedBlog.status === "published") {
      submitBlog(updatedBlog, "update", req.user?._id).catch((err) => console.error("IndexNow error:", err))
    }

    const populatedBlog = await Blog.findById(updatedBlog._id)
      .populate("blogCategory", "name nameAr slug")
      .populate("topic", "name nameAr slug color")
      .populate("brand", "name nameAr slug logo")

    if (req.user) {
      await logActivity({
        user: req.user,
        action: "UPDATE",
        module: "BLOGS",
        description: `Quick edited blog: ${updatedBlog.title}`,
        targetId: updatedBlog._id.toString(),
        targetName: updatedBlog.title,
        previousData: previous,
        newData: { title: updatedBlog.title, slug: updatedBlog.slug, status: updatedBlog.status },
        req,
      })
    }

    await invalidateCache(["blogs", "blogCategories", "blogTopics", "blogBrands"])

    res.json(populatedBlog)
  }),
)

// @desc    Delete blog
// @route   DELETE /api/blogs/:id
// @access  Private/Admin
router.delete(
  "/:id",
  protect,
  admin,
  asyncHandler(async (req, res) => {
    // Validate ObjectId format
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      res.status(400)
      throw new Error("Invalid blog ID format")
    }
    
    const blog = await Blog.findById(req.params.id)

    if (!blog) {
      res.status(404)
      throw new Error("Blog not found")
    }

    const blogTitle = blog.title
    await blog.deleteOne()

    // Submit to IndexNow
    submitBlog(blog, "delete", req.user?._id).catch(err => console.error("IndexNow error:", err))

    // Log activity
    if (req.user) {
      await logActivity({
        user: req.user,
        action: "DELETE",
        module: "BLOGS",
        description: `Deleted blog: ${blogTitle}`,
        targetId: req.params.id,
        targetName: blogTitle,
        req,
      })
    }

    await invalidateCache(["blogs", "blogCategories", "blogTopics", "blogBrands"])

    res.json({ message: "Blog deleted successfully" })
  }),
)

export default router
