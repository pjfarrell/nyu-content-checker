// Train the flag classifier on reviewer decisions, store it, make it active, and score open flags.
// Retraining = running this again as reviews accumulate (the API retrains automatically after new reviews).
// Usage: npm run train
import { cli, isMain, prisma } from './db.ts'
import { FEATURES, flagFeatures, scoreOpenFlags } from './features.ts'
import { auc, fitLogistic, looScores } from './logistic.ts'

const MIN_REVIEWS = 10

export async function runTrain(): Promise<string> {
  const out: string[] = []
  const rows = (await flagFeatures()).filter(r => r.label !== null)
  const X = rows.map(r => r.x), y = rows.map(r => r.label!)
  const confirmed = y.filter(v => v === 1).length
  if (rows.length < MIN_REVIEWS || confirmed === 0 || confirmed === rows.length) {
    return `Not enough reviews to train: ${rows.length} reviewed (${confirmed} confirmed). Need ${MIN_REVIEWS}+ with both decisions.`
  }
  const weights = fitLogistic(X, y)
  const loo = looScores(X, y)
  const cv = loo.filter((p, i) => (p >= 0.5) === (y[i] === 1)).length / y.length
  const cvAuc = auc(loo, y)
  const baseline = Math.max(confirmed, rows.length - confirmed) / rows.length
  const model = await prisma.$transaction(async tx => {
    await tx.classifier_model.updateMany({ where: { is_active: true }, data: { is_active: false } })
    return tx.classifier_model.create({ data: {
      algorithm: 'logistic-regression', features: [...FEATURES], weights: weights.map(w => Number(w.toFixed(4))),
      n_samples: rows.length, n_confirmed: confirmed, cv_accuracy: Number(cv.toFixed(3)), baseline_accuracy: Number(baseline.toFixed(3)), is_active: true } })
  })
  await scoreOpenFlags()
  await prisma.$executeRaw`CALL refresh_summaries()`
  out.push(`classifier ${model.classifier_model_id}: ${rows.length} reviews (${confirmed} confirmed), leave-one-out accuracy ${cv.toFixed(3)} vs majority baseline ${baseline.toFixed(3)}; leave-one-out AUC ${cvAuc.toFixed(3)} (0.5 = random order)`)
  const ranked = rows.map((r, i) => ({ id: r.flag_id, y: r.label, p: loo[i] })).sort((a, b) => b.p - a.p)
  out.push(`  leave-one-out ranking, best-first: ${ranked.map(r => `${r.id}${r.y ? '*' : ''}`).join(' ')}  (* = confirmed)`)
  for (const [i, f] of FEATURES.entries()) out.push(`  ${f.padEnd(18)} ${weights[i] >= 0 ? ' ' : ''}${weights[i].toFixed(3)}`)
  out.push(`  ${'bias'.padEnd(18)} ${weights[FEATURES.length].toFixed(3)}`)
  return out.join('\n')
}

if (isMain(import.meta.url)) cli(runTrain)
