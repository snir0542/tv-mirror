import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeVectors } from '../tools/golden'

describe('golden vectors', () => {
  it('test/golden/vectors.json matches the TypeScript (run npx tsx tools/golden.ts after changes)', async () => {
    const saved = JSON.parse(fs.readFileSync(path.join(__dirname, 'golden', 'vectors.json'), 'utf8'))
    expect(await computeVectors()).toEqual(saved)
  }, 60000)
})
