const { z } = require("zod");
const { CATEGORIES, LIMITS } = require("./support");

const threadCreateSchema = z.object({
  subject: z.string().trim().min(LIMITS.subjectMin).max(LIMITS.subjectMax),
  category: z.enum(CATEGORIES).default("other"),
  body: z.string().trim().min(1).max(LIMITS.body),
});

const messageSchema = z.object({
  body: z.string().trim().min(1).max(LIMITS.body),
});

const platformStatusSchema = z.object({
  status: z.enum(["open", "closed"]),
});

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });

const platformListQuerySchema = z.object({
  status: z.enum(["active", "open", "answered", "closed", "all"]).optional(),
  institutionId: z.coerce.number().int().positive().optional(),
});

module.exports = { threadCreateSchema, messageSchema, platformStatusSchema, idParamSchema, platformListQuerySchema };
