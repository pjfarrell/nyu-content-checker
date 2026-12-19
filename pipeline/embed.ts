// Local sentence embeddings (no API key; text never leaves the machine).
// First use downloads the model (~25 MB) from Hugging Face into the transformers.js cache.
import { pipeline } from '@huggingface/transformers'

export const EMBEDDING_MODEL = 'onnx-community/all-MiniLM-L6-v2-ONNX'
let extractor: Awaited<ReturnType<typeof pipeline<'feature-extraction'>>> | undefined

export async function embed(text: string): Promise<Float32Array> {
  extractor ??= await pipeline('feature-extraction', EMBEDDING_MODEL)
  const out = await extractor(text, { pooling: 'mean', normalize: true })
  return out.data as Float32Array
}

// Vectors are L2-normalized, so the dot product is the cosine similarity.
export const cosine = (a: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s }

export const toBlob = (v: Float32Array) => new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer)
export const fromBlob = (b: Uint8Array) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))
