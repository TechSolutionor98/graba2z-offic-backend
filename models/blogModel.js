import mongoose from "mongoose"
import { getBlogConnection } from "../config/db.js"

const blogSchema = new mongoose.Schema(
  {
    blogName: {
      type: String,
      required: true,
      trim: true,
    },
    blogNameAr: {
      type: String,
      trim: true,
      default: "",
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    titleAr: {
      type: String,
      trim: true,
      default: "",
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ["draft", "published", "archived"],
      default: "draft",
    },
    featured: {
      type: Boolean,
      default: false,
    },
    trending: {
      type: Boolean,
      default: false,
    },
    blogCategory: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BlogCategory",
    },
    // Keep old fields for backward compatibility
    mainCategory: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
    },
    subCategory1: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SubCategory",
    },
    subCategory2: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SubCategory",
    },
    subCategory3: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SubCategory",
    },
    subCategory4: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SubCategory",
    },
    topic: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BlogTopic",
    },
    brand: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BlogBrand",
    },
    mainImage: {
      type: String,
    },
    additionalImage: {
      type: String,
    },
    readMinutes: {
      type: Number,
      default: 5,
    },
    postedBy: {
      type: String,
      required: true,
    },
    postedByAr: {
      type: String,
      trim: true,
      default: "",
    },
    description: {
      type: String,
      required: true,
    },
    descriptionAr: {
      type: String,
      default: "",
    },
    metaTitle: {
      type: String,
    },
    metaTitleAr: {
      type: String,
      default: "",
    },
    metaDescription: {
      type: String,
    },
    metaDescriptionAr: {
      type: String,
      default: "",
    },
    // The JSON-LD the author pastes in. Stored as `schemaMarkup`, never
    // `schema`: a Mongoose document already has a `schema` property -- its own
    // Schema -- and defining a path by that name replaces it with this string.
    // Mongoose then breaks in places that have nothing to do with this field,
    // the loudest being that saving a blog with no tags threw
    // "doc.schema.indexedPaths is not a function", because casting an empty
    // array asks the document for its schema. insertMany and the array helpers
    // read doc.schema too.
    //
    // The API still calls it `schema` in both directions -- see the toJSON
    // transform below and the routes -- so nothing outside this file changed.
    schemaMarkup: {
      type: String,
      default: "",
    },
    tags: mongoose.Schema.Types.Mixed,
    tagsAr: {
      type: [String],
      default: [],
    },
    views: {
      type: Number,
      default: 0,
    },
    likes: {
      type: Number,
      default: 0,
    },
    shares: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
    // Put `schemaMarkup` back out as `schema`, so the admin form and the blog
    // page keep the field name they have always sent and read. The rename is a
    // storage detail; it stops at the edge of this model.
    toJSON: {
      transform(doc, ret) {
        ret.schema = ret.schemaMarkup ?? ""
        delete ret.schemaMarkup
        return ret
      },
    },
    toObject: {
      transform(doc, ret) {
        ret.schema = ret.schemaMarkup ?? ""
        delete ret.schemaMarkup
        return ret
      },
    },
  },
)

// Index for search functionality (removed tags from text index to fix validation error)
blogSchema.index({ title: "text", description: "text" })
blogSchema.index({ status: 1, createdAt: -1 })
blogSchema.index({ status: 1, featured: 1, createdAt: -1 })
blogSchema.index({ status: 1, trending: 1, createdAt: -1 })

function getModel() {
  const connection = getBlogConnection()
  if (connection.models.Blog) {
    return connection.models.Blog
  }
  return connection.model("Blog", blogSchema)
}

const BlogProxy = new Proxy(function() {}, {
  get(target, prop) {
    return getModel()[prop]
  },
  construct(target, args) {
    const Model = getModel()
    return new Model(...args)
  },
  apply(target, thisArg, args) {
    return getModel()(...args)
  }
})

export default BlogProxy

