import { test } from 'node:test'
import assert from 'node:assert/strict'
import { auc, fitLogistic, looAccuracy, predict } from './logistic.ts'

test('learns a separable rule and generalizes (leave-one-out)', () => {
  // Label = 1 when feature 0 is set; feature 1 is noise.
  const X = [[1, 0], [1, 1], [1, 0], [1, 1], [0, 0], [0, 1], [0, 0], [0, 1]]
  const y = [1, 1, 1, 1, 0, 0, 0, 0]
  const w = fitLogistic(X, y)
  assert.ok(predict(w, [1, 0]) > 0.5 && predict(w, [0, 1]) < 0.5)
  assert.ok(Math.abs(w[0]) > Math.abs(w[1]))
  assert.equal(looAccuracy(X, y), 1)
})

test('auc: perfect, random, and tied orderings', () => {
  assert.equal(auc([0.9, 0.8, 0.2, 0.1], [1, 1, 0, 0]), 1)
  assert.equal(auc([0.1, 0.9], [1, 0]), 0)
  assert.equal(auc([0.5, 0.5], [1, 0]), 0.5)
})
