// Logistic regression, written out (no ML library): batch gradient descent with L2 regularization.
// Small data (tens to hundreds of reviewed flags) makes this exact and fast.

export const sigmoid = (z: number) => 1 / (1 + Math.exp(-z))
/** weights = [w_1..w_n, bias] */
export const predict = (w: number[], x: number[]) => sigmoid(x.reduce((s, v, i) => s + v * w[i], w[x.length]))

export function fitLogistic(X: number[][], y: number[], { lr = 0.5, epochs = 3000, l2 = 0.05 } = {}): number[] {
  const n = X.length, d = X[0].length
  const w = new Array(d + 1).fill(0)
  for (let e = 0; e < epochs; e++) {
    const g = new Array(d + 1).fill(0)
    for (let i = 0; i < n; i++) {
      const err = predict(w, X[i]) - y[i]
      for (let j = 0; j < d; j++) g[j] += err * X[i][j]
      g[d] += err
    }
    for (let j = 0; j < d; j++) w[j] -= lr * (g[j] / n + l2 * w[j]) // bias is not regularized
    w[d] -= lr * (g[d] / n)
  }
  return w
}

/** Leave-one-out predictions: train on n-1, predict the one left out, repeat for each. */
export function looScores(X: number[][], y: number[], opts?: Parameters<typeof fitLogistic>[2]): number[] {
  return X.map((x, i) => predict(fitLogistic(X.filter((_, k) => k !== i), y.filter((_, k) => k !== i), opts), x))
}

export function looAccuracy(X: number[][], y: number[], opts?: Parameters<typeof fitLogistic>[2]): number {
  return looScores(X, y, opts).filter((p, i) => (p >= 0.5) === (y[i] === 1)).length / X.length
}

/** AUC: the chance a random confirmed flag scores above a random dismissed one (ties count half).
 *  This is what a best-first queue needs; 0.5 = no better than random order. */
export function auc(scores: number[], y: number[]): number {
  const pos = scores.filter((_, i) => y[i] === 1), neg = scores.filter((_, i) => y[i] === 0)
  let s = 0
  for (const p of pos) for (const n of neg) s += p > n ? 1 : p === n ? 0.5 : 0
  return s / (pos.length * neg.length)
}
