import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import cases from '../helpers/chunk_buildings_codec_cases.json';
import {
  encodeChunkBuildings,
  expandChunkBuildings,
  parseChunkBuildings,
} from '../../src/world3d/chunkBuildingsCodec.ts';

type NodeProcess = { env: Record<string, string | undefined>; execPath: string };
type SpawnResult = { status: number | null; stdout: string; stderr: string };
type Spawn = (
  command: string,
  args: string[],
  options: { cwd?: string; encoding: 'utf8' },
) => SpawnResult;
const proc = (globalThis as unknown as { process: NodeProcess }).process;
const spawn = spawnSync as unknown as Spawn;

function pythonCommand(): string[] | null {
  const candidates: string[][] = [
    ...(proc.env.WORLD_PYTHON ? [[proc.env.WORLD_PYTHON]] : []),
    ...(proc.env.VD_PYTHON ? [[proc.env.VD_PYTHON]] : []),
    ['python3'],
    ['python'],
    ['uv', 'run', '--no-project', 'python'],
  ];
  for (const base of candidates) {
    const probe = spawn(base[0], [...base.slice(1), '--version'], { encoding: 'utf8' });
    if (probe.status === 0 && /Python 3/.test(`${probe.stdout}${probe.stderr}`)) return base;
  }
  return null;
}

const python = pythonCommand();
const repo = path.resolve('.');
const casesPath = path.resolve('tests/helpers/chunk_buildings_codec_cases.json');

function pythonProbe(): {
  tokenProbes: Record<string, { accepted: boolean; kind?: string; ring?: number[]; firstRingNegativeZero?: boolean; errorType?: string; error?: string }>;
  numberFormat: Record<string, { ok: boolean; text?: string; errorType?: string }>;
  writerRejects: Record<string, { rejected: boolean; errorType?: string; text?: string }>;
  encoderRejectsNonFiniteMetadata: false | { rejected: true; errorType?: string };
} {
  const result = spawn(
    python![0],
    [...python!.slice(1), '-I', '-X', 'utf8', 'tests/helpers/chunk_buildings_codec_probe.py', repo, casesPath],
    { cwd: repo, encoding: 'utf8' },
  );
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  return JSON.parse(result.stdout);
}

/** Canonical JS text for the same number token; -0 is kept as raw -0 like the production writer. */
function canonicalNumberText(token: string): string {
  const value = JSON.parse(token) as unknown;
  return JSON.stringify(
    value,
    (_key, item) =>
      Object.is(item, -0)
        ? (JSON as unknown as { rawJSON: (text: string) => unknown }).rawJSON('-0')
        : item,
  );
}

describe.skipIf(!python)('chunk buildings codec TS/Python differential validation', () => {
  it('agrees on integral kind/index token semantics including -0, 1.0 and 1e0', () => {
    const probe = pythonProbe();
    for (const [name, text] of Object.entries(cases.tokenProbes)) {
      let tsAccepted = true;
      let tsResult: { kind?: string; ring?: number[]; negativeZero?: boolean } = {};
      let tsError = '';
      try {
        const parsed = parseChunkBuildings(text);
        const building = parsed.buildings[0] as unknown as {
          id?: string;
          surfaces?: { kind: string; rings: number[][] }[];
        };
        if (building?.surfaces?.[0]) {
          tsResult = {
            kind: building.surfaces[0].kind,
            ring: building.surfaces[0].rings[0],
            negativeZero: Object.is(building.surfaces[0].rings[0][0], -0),
          };
        }
      } catch (error) {
        tsAccepted = false;
        tsError = error instanceof Error ? error.message : String(error);
      }
      const py = probe.tokenProbes[name];
      expect(py, name).toBeDefined();
      expect(py.accepted, `${name}: TS ${tsAccepted ? 'accepted' : tsError} vs Python ${py.error ?? 'accepted'}`).toBe(tsAccepted);
      if (tsAccepted) {
        if (tsResult.kind !== undefined) expect(py.kind, `${name} kind`).toBe(tsResult.kind);
        if (tsResult.ring !== undefined) {
          expect(py.ring, `${name} ring`).toEqual(tsResult.ring);
          if (name === 'signed_zero_vertex') {
            expect(tsResult.negativeZero, `${name} TS signed zero`).toBe(true);
            expect(py.firstRingNegativeZero, `${name} Python signed zero`).toBe(true);
          }
        }
      }
      if (name === 'huge_int_vertex') {
        expect(tsError).toMatch(/Invalid indexed vertices/);
        expect(py.errorType, 'huge integer must reject with ValueError, not overflow').toBe('ValueError');
        expect(py.error).toMatch(/Invalid indexed vertices/);
      }
    }
  });

  it('rejects non-finite metadata and oversized numbers consistently', () => {
    const probe = pythonProbe();
    expect(probe.tokenProbes.compact_metadata_overflow.accepted).toBe(false);
    expect(probe.tokenProbes.legacy_metadata_nan_token.accepted).toBe(false);
    expect(probe.tokenProbes.legacy_metadata_inf_token.accepted).toBe(false);
    expect(probe.tokenProbes.vertex_nan_token.accepted).toBe(false);
    expect(probe.tokenProbes.vertex_inf_token.accepted).toBe(false);
    expect(probe.tokenProbes.vertex_overflow_token.accepted).toBe(false);
    expect(probe.tokenProbes.huge_int_vertex.errorType).toBe('ValueError');
    expect(probe.encoderRejectsNonFiniteMetadata === false ? false : probe.encoderRejectsNonFiniteMetadata.rejected).toBe(true);

    // TS direct API treats a present-but-undefined encoding as unknown like Python treats present null.
    expect(() =>
      expandChunkBuildings({ schema: 'campus-tile/0.2', chunk: 'x', buildings: [], geometryEncoding: undefined }),
    ).toThrow(/Unknown chunk geometry encoding/);

    const nonFiniteMetadata = {
      schema: 'campus-tile/0.2',
      chunk: 'x',
      buildings: [
        {
          id: 'x',
          addresses: [],
          function: null,
          measuredHeight: null,
          baseY: Infinity,
          vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
          surfaces: [[0, [[0, 1, 2]]]],
        },
      ],
      geometryEncoding: 'indexed-tuples-v1',
    };
    expect(() => expandChunkBuildings(nonFiniteMetadata)).toThrow(/metadata/);
    const encodeNonFinite = {
      schema: 'campus-tile/0.2',
      chunk: 'x',
      buildings: [
        {
          id: 'x',
          addresses: [],
          function: null,
          measuredHeight: null,
          baseY: Infinity,
          surfaces: [{ kind: 'ground' as const, rings: [[0, 0, 0, 1, 0, 0, 0, 0, 1]] }],
        },
      ],
    };
    expect(() => encodeChunkBuildings(encodeNonFinite)).toThrow(/metadata/);
  });

  it('writes canonical number spellings equal to JS for >=1e21 and rejects out-of-domain values', () => {
    const probe = pythonProbe();
    for (const token of cases.numberTokens) {
      const py = probe.numberFormat[token];
      expect(py, token).toMatchObject({ ok: true });
      expect(py.text, token).toBe(canonicalNumberText(token));
    }
    for (const name of cases.writerRejectValues) {
      const writer = probe.writerRejects[name];
      expect(writer, name).toMatchObject({ rejected: true });
      expect(writer.errorType, `${name} must reject as ValueError`).toBe('ValueError');
    }
  });
});
