import { kv } from "../lib/db.js";
import { securityHeaders } from "../lib/http.js";
import { storage } from "../lib/storage.js";
import { loadFiles, filesKey, legacyFile } from "../lib/owner.js";
import { publicListing } from "../lib/tree.js";
import { QUOTAS } from "../lib/limits.js";

export default async function handler(req, res) {
  securityHeaders(res);

  if (req.method !== "GET") {
    return res.status(405).json({ message: "Method Not Allowed" });
  }

  try {
    const { id, token } = req.query;

    if (!id || typeof id !== "string" || id.length > 20) {
      return res.status(400).json({ message: "Invalid paste ID" });
    }

    // Sanitize ID: only allow alphanumeric characters
    if (!/^[a-zA-Z0-9]+$/.test(id)) {
      return res.status(400).json({ message: "Invalid paste ID format" });
    }

    // ── Single HGETALL — 1 DB request for all paste data ──
    const paste = await kv.hgetall(`paste:${id}`);

    if (!paste || !paste.createdAt) {
      return res.status(404).json({ message: "Paste not found" });
    }

    // ── Burn after reading check ──
    if (paste.burned === "true") {
      return res.status(410).json({ message: "This paste has been burned after reading" });
    }

    // ── Auth check ──
    const isOpenAccess = !paste.pin || paste.pin === "";
    const isValidToken = token && (token === paste.adminToken || token === paste.viewerToken);

    if (!isOpenAccess && !isValidToken) {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const viewerCount = 0;
    const fileState = await loadFiles("paste", id);
    const listing = publicListing(fileState);
    const legacy = legacyFile(paste);
    if (legacy) {
      listing.files.unshift(legacy);
      listing.totalSize += legacy.size;
    }

    // ── Burn after reading: first read destroys the paste for everyone ──
    if (paste.burnAfterReading === "true") {
      await kv.hset(`paste:${id}`, { burned: "true" });
      await kv.del(filesKey("paste", id));
      const pathnames = Object.values(fileState.files).map((f) => f.pathname);
      if (paste.blobUrl) pathnames.push(paste.blobUrl);
      storage.remove(pathnames.filter(Boolean)).catch(() => {});
    }

    const allowComments = paste.allowComments === "true";
    let comments = [];
    if (allowComments && paste.comments) {
      try {
        comments = typeof paste.comments === "string" ? JSON.parse(paste.comments) : paste.comments;
      } catch (e) {
        comments = [];
      }
    }

    return res.status(200).json({
      content: paste.content || "",
      allowComments,
      comments,
      viewerCount,
      ttl: paste.ttl || "24h",
      burnAfterReading: paste.burnAfterReading === "true",
      createdAt: Number(paste.createdAt),
      role: token === paste.adminToken ? "admin" : "viewer",
      files: listing.files,
      totalSize: listing.totalSize,
      quota: QUOTAS.paste,
    });
  } catch (error) {
    console.error("Content GET Error:", error);
    return res.status(500).json({ message: "Internal Server Error" });
  }
}
