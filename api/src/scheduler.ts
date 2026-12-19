// Runs the data pipeline with no one at the keyboard: ingest -> analyze on a timer (and on demand),
// and retrains the flag classifier when the data or the reviews change.
import { env, prisma } from '../../pipeline/db.ts'
import { runIngest } from '../../pipeline/ingest.ts'
import { runAnalyze } from '../../pipeline/analyze.ts'
import { runTrain } from '../../pipeline/train.ts'

const INTERVAL_MS = Number(env('PIPELINE_INTERVAL_HOURS', '24')) * 3_600_000
const RETRAIN_AFTER_REVIEWS = Number(env('RETRAIN_AFTER_REVIEWS', '5'))

type Run = { trigger: 'schedule' | 'manual'; started_at: Date; finished_at?: Date; ingest?: string; analyze?: string; train?: string; error?: string }
export const status: { running: boolean; last?: Run; next_at?: Date } = { running: false }

/** Reviews recorded since the active model was trained (all reviews if there is no model yet). */
async function reviewsSinceTraining(): Promise<number> {
  const model = await prisma.classifier_model.findFirst({ where: { is_active: true }, select: { trained_at: true } })
  return prisma.review.count({ where: model ? { decided_at: { gt: model.trained_at } } : {} })
}

/** Retrain when enough new decisions exist (or always, when the source data just changed). */
export async function maybeRetrain(dataChanged = false): Promise<string | null> {
  const fresh = await reviewsSinceTraining()
  if (fresh >= RETRAIN_AFTER_REVIEWS || (dataChanged && fresh > 0) || (dataChanged && !(await prisma.classifier_model.count()))) return runTrain()
  return null
}

/** One full pass. Returns false if a pass is already running (one at a time). */
export async function runPipeline(trigger: Run['trigger']): Promise<boolean> {
  if (status.running) return false
  status.running = true
  const run: Run = { trigger, started_at: new Date() }
  status.last = run
  try {
    run.ingest = await runIngest()
    run.analyze = await runAnalyze()
    const newVersions = await prisma.fetch_log.count({ where: { outcome: 'new_version', checked_at: { gte: run.started_at } } })
    run.train = (await maybeRetrain(newVersions > 0)) ?? `not retrained (${newVersions} changed pages; fewer than ${RETRAIN_AFTER_REVIEWS} new reviews)`
  } catch (e) {
    run.error = e instanceof Error ? e.message : String(e)
    console.error('pipeline run failed:', e)
  } finally {
    run.finished_at = new Date()
    status.next_at = new Date(run.started_at.getTime() + INTERVAL_MS) // the next tick re-reads it from model_run
    status.running = false
  }
  return true
}

/** Check every 10 minutes whether the last analysis run is older than the interval. */
export function startScheduler() {
  const tick = async () => {
    const last = await prisma.model_run.findFirst({ orderBy: { started_at: 'desc' }, select: { started_at: true } })
    const due = new Date((last?.started_at.getTime() ?? 0) + INTERVAL_MS)
    status.next_at = due
    if (due <= new Date()) await runPipeline('schedule')
  }
  tick().catch(e => console.error('scheduler:', e))
  setInterval(() => tick().catch(e => console.error('scheduler:', e)), 10 * 60_000).unref()
}
