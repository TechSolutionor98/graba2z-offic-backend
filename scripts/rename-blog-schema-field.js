/**
 * Rename the blogs collection's `schema` field to `schemaMarkup`.
 *
 * A Mongoose document already owns a property called `schema` -- its own Schema
 * -- so a path by that name shadowed it, and `doc.schema` came back as the
 * author's JSON-LD string. Mongoose reads `doc.schema` in a handful of places,
 * the visible one being the cast of an empty array, which is why every blog
 * saved without tags died on "doc.schema.indexedPaths is not a function".
 *
 * The model now stores the markup as `schemaMarkup` and still speaks `schema`
 * over the API. This moves the documents already written under the old name.
 * It is safe to run more than once: documents that have moved are not matched.
 *
 * Usage:
 *   node scripts/rename-blog-schema-field.js          # report only
 *   node scripts/rename-blog-schema-field.js --apply  # make the change
 */

import dotenv from "dotenv"
import { connectBlogDB, getBlogConnection } from "../config/db.js"

dotenv.config()

const run = async () => {
  const apply = process.argv.includes("--apply")

  try {
    await connectBlogDB()
    const blogs = getBlogConnection().collection("blogs")

    const total = await blogs.countDocuments({})
    const needsMove = await blogs.countDocuments({ schema: { $exists: true } })
    const alreadyMoved = await blogs.countDocuments({ schemaMarkup: { $exists: true } })
    // Both fields present means an earlier partial run, or a write through the
    // new model onto an un-migrated document. The old value is the one to keep
    // only where the new field is empty, so those are reported, never guessed.
    const conflicted = await blogs.countDocuments({
      schema: { $exists: true },
      schemaMarkup: { $exists: true, $nin: ["", null] },
    })

    console.log(`blogs                 ${total}`)
    console.log(`with old 'schema'     ${needsMove}`)
    console.log(`with 'schemaMarkup'   ${alreadyMoved}`)
    console.log(`both, new non-empty   ${conflicted}`)

    if (conflicted > 0) {
      console.log("\n⚠️  Some documents hold both fields with a non-empty new value.")
      console.log("    Their old 'schema' is dropped rather than overwriting newer markup.")
    }

    if (!apply) {
      console.log("\nDry run. Re-run with --apply to make the change.")
      process.exit(0)
    }

    const moved = await blogs.updateMany(
      { schema: { $exists: true }, $or: [{ schemaMarkup: { $exists: false } }, { schemaMarkup: { $in: ["", null] } }] },
      { $rename: { schema: "schemaMarkup" } },
    )
    const dropped = await blogs.updateMany(
      { schema: { $exists: true } },
      { $unset: { schema: "" } },
    )

    console.log(`\n✅ renamed ${moved.modifiedCount}, dropped ${dropped.modifiedCount} leftover 'schema' field(s)`)
    console.log(`   remaining with old field: ${await blogs.countDocuments({ schema: { $exists: true } })}`)
    process.exit(0)
  } catch (error) {
    console.error("❌ Error:", error.message)
    process.exit(1)
  }
}

run()
