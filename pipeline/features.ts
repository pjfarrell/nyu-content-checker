// Features for the flag classifier, read from the database in one query, plus logistic-regression scoring.
import { prisma } from './db.ts'
import { predict } from './logistic.ts'

export const FEATURES = [
  'is_contradiction', 'is_duplicate', 'is_outdated',
  'confidence', 'similarity', 'cross_site',
  'fact_deadline', 'fact_requirement', 'fact_contact',
  'log_body_length',
] as const

export type FlagRow = { flag_id: bigint; label: number | null; x: number[] }

/** One feature vector per flag. label = 1 confirmed, 0 dismissed (latest review), null = not reviewed. */
export async function flagFeatures(where = 'TRUE'): Promise<FlagRow[]> {
  const rows = await prisma.$queryRawUnsafe<any[]>(`
    SELECT f.flag_id, f.flag_type, f.confidence,
           COALESCE(l.similarity, 0) AS similarity,
           (p2.site_id IS NOT NULL AND p2.site_id <> p1.site_id) AS cross_site,
           fa.fact_type, CHAR_LENGTH(s1.body) AS body_length,
           (SELECT r.decision FROM review r WHERE r.flag_id = f.flag_id ORDER BY r.decided_at DESC, r.review_id DESC LIMIT 1) AS decision
    FROM flag f
    JOIN section s1 ON s1.section_id = f.section_id
    JOIN page p1    ON p1.page_id = s1.page_id
    LEFT JOIN section s2 ON s2.section_id = f.related_section_id
    LEFT JOIN page p2    ON p2.page_id = s2.page_id
    LEFT JOIN fact fa    ON fa.fact_id = f.fact_id
    LEFT JOIN section_link l ON l.section_a_id = LEAST(f.section_id, f.related_section_id)
                            AND l.section_b_id = GREATEST(f.section_id, f.related_section_id)
    WHERE ${where}`)
  return rows.map(r => ({
    flag_id: BigInt(r.flag_id),
    label: r.decision == null ? null : r.decision === 'confirm' ? 1 : 0,
    x: [
      +(r.flag_type === 'contradiction'), +(r.flag_type === 'duplicate'), +(r.flag_type === 'outdated'),
      Number(r.confidence), Number(r.similarity), Number(r.cross_site),
      +(r.fact_type === 'deadline'), +(r.fact_type === 'requirement'), +(r.fact_type === 'contact'),
      Math.log10(1 + Number(r.body_length)) / 4,
    ],
  }))
}

/** Score every open, current flag with the active classifier (if any). Returns the model id used. */
export async function scoreOpenFlags(): Promise<number | null> {
  const model = await prisma.classifier_model.findFirst({ where: { is_active: true } })
  if (!model) return null
  const w = model.weights as number[]
  for (const r of await flagFeatures(`f.status IN ('flagged','assigned','under_review') AND f.is_stale = FALSE`))
    await prisma.flag.update({ where: { flag_id: r.flag_id }, data: { predicted_confirm: Number(predict(w, r.x).toFixed(3)), classifier_model_id: model.classifier_model_id } })
  return model.classifier_model_id
}
