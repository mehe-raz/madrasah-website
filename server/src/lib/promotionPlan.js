// Pure (no DB) part of the year-end class promotion — see lib/promotion.js for
// what a promotion changes. Kept separate so it can be unit tested without a
// database.
const STAY = "__stay__";
const GRADUATE = "__graduate__";
const MAX_YEAR_LEN = 20;

class PromotionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function parentKey(path) {
  return path.slice(0, -1).map((p) => p.en).join("/");
}

// For every leaf class: the next leaf under the SAME parent (department/group),
// in tree order, or null for the last one. This is only a suggestion; the admin
// confirms or changes every row on the screen.
function suggestNextMap(leaves) {
  const out = {};
  leaves.forEach((leaf, i) => {
    let next = null;
    for (let j = i + 1; j < leaves.length; j++) {
      if (parentKey(leaves[j].path) === parentKey(leaf.path)) {
        next = leaves[j].en;
        break;
      }
    }
    out[leaf.en] = { bn: leaf.bn, bnPath: leaf.bnPath, next };
  });
  return out;
}

// students: Active rows { id, class, status, academicYear }
// mappings: { [fromClass]: toClassEn | "__stay__" | "__graduate__" }
// holdBackIds: ids that stay in their class (repeaters)
// validTargets: Set of leaf `en` values a student may be moved to
function planPromotion({ students, mappings, holdBackIds = [], validTargets, academicYear }) {
  const hold = new Set(holdBackIds.map(Number));
  const changes = [];
  const counts = { promoted: 0, graduated: 0, stayed: 0 };
  for (const s of students) {
    const target = mappings[s.class];
    let toClass = s.class;
    let toStatus = s.status;
    let toYear = academicYear;
    let kind = "stayed";
    if (target && target !== STAY && !hold.has(s.id)) {
      if (target === GRADUATE) {
        toStatus = "Inactive";
        toYear = s.academicYear ?? null; // keep their last academic year
        kind = "graduated";
      } else if (target !== s.class) {
        if (!validTargets.has(target)) throw new PromotionError(`অজানা ক্লাস: ${target}`);
        toClass = target;
        kind = "promoted";
      }
    }
    counts[kind]++;
    changes.push({
      id: s.id,
      fromClass: s.class,
      toClass,
      fromStatus: s.status,
      toStatus,
      fromYear: s.academicYear ?? null,
      toYear: toYear ?? null,
    });
  }
  return { changes, counts };
}

function cleanYear(value) {
  const year = String(value ?? "").trim();
  if (!year || year.length > MAX_YEAR_LEN) throw new PromotionError("নতুন শিক্ষাবর্ষ আবশ্যক (সর্বোচ্চ ২০ অক্ষর)");
  return year;
}

module.exports = { STAY, GRADUATE, PromotionError, suggestNextMap, planPromotion, cleanYear };
