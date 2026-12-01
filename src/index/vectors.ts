export function normalizeVector(input: unknown, maxDimensions: number): number[] {
  if (!Array.isArray(input) && !(input instanceof Float32Array)) {
    throw new TypeError('vector must be an array of finite numbers or a Float32Array')
  }
  if (input.length === 0) throw new RangeError('vector must not be empty')
  if (input.length > maxDimensions) {
    throw new RangeError(`vector dimension ${input.length} exceeds maximum ${maxDimensions}`)
  }
  const vector: number[] = []
  for (const value of input) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError('vector must contain only finite numbers')
    }
    vector.push(value)
  }
  return vector
}

export function encodeVectorBlob(vector: readonly number[]): Uint8Array {
  const buffer = Buffer.allocUnsafe(vector.length * Float32Array.BYTES_PER_ELEMENT)
  for (let index = 0; index < vector.length; index += 1) {
    buffer.writeFloatLE(vector[index] ?? 0, index * Float32Array.BYTES_PER_ELEMENT)
  }
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
}

export function decodeVectorBlob(value: unknown): number[] | undefined {
  if (!(value instanceof Uint8Array)) return undefined
  if (value.byteLength === 0 || value.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) return undefined
  const buffer = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  const vector: number[] = []
  for (let offset = 0; offset < buffer.byteLength; offset += Float32Array.BYTES_PER_ELEMENT) {
    const number = buffer.readFloatLE(offset)
    if (!Number.isFinite(number)) return undefined
    vector.push(number)
  }
  return vector
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number | undefined {
  if (left.length === 0 || left.length !== right.length) return undefined
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    dot += a * b
    leftNorm += a * a
    rightNorm += b * b
  }
  if (leftNorm === 0 || rightNorm === 0) return 0
  const score = dot / Math.sqrt(leftNorm * rightNorm)
  return Math.max(-1, Math.min(1, score))
}

export function vectorFromUnknown(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined
  const vector: number[] = []
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isFinite(item)) return undefined
    vector.push(item)
  }
  return vector.length > 0 ? vector : undefined
}
