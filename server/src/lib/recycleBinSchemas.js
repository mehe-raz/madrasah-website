const { z } = require("zod");
const { ENTITY_TYPES } = require("./recycleBin");

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const listQuerySchema = z.object({
  type: z.enum(ENTITY_TYPES).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

module.exports = { idParamSchema, listQuerySchema };
